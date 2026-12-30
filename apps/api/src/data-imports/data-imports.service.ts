import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataImportStatus, DataImportRunStatus, Prisma, type DataImport } from '@prisma/client';
import { randomUUID } from 'crypto';
import { createWriteStream } from 'fs';
import { mkdir, writeFile, readFile, access, rename, rm } from 'fs/promises';
import { join } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { isAdministrator, type PersonActor } from '../access/access-actor';
import { AccessService } from '../access/access.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  STORAGE_PROVIDER,
  StorageProvider,
} from '../storage/providers/storage-provider.interface';
import { CatalogListingCache } from '../connections/catalog-cache/catalog-listing-cache.service';
import { removeConnection } from '../connections/connection-removal';
import { modelsOnConnection } from '../semantic-models/sources/source-rows';
import { encrypt, getEncryptionKey } from '../common/utils/encryption.util';
import { errorKind } from '../common/utils/error-kind';
import { writeParquetBatches } from '../common/utils/duckdb-writer';
import { JOB_STARTER_SELECT } from '../common/jobs/job-steps';
import { csvTableName, plannedTables, sheetNotFound } from './data-imports.parser';
import { ImportFileContentError, ImportFileReader, ImportFileReadError } from './import-file-reader.service';
import { CANCELLED_MESSAGE, finalEvent, publicRun, type PublicImportRun } from './import-run-view';
import {
  LIVE_IMPORT_RUN,
  liveImportRun,
  LiveImportRunsService,
  waitingImport,
  type ImportJob,
  type ImportJobState,
} from './live-import-runs.service';
import { UpdateImportDto } from './dto/update-import.dto';
import { ImportQueryDto } from './dto/import-query.dto';
import { CreateImportRunDto } from './dto/create-run.dto';
import { RunQueryDto } from './dto/run-query.dto';
import { PreviewRequestDto } from './dto/preview-request.dto';
import {
  CsvParseResult,
  DataImportStreamEvent,
  ExcelParseResult,
  FailedParseResult,
  ImportConfig,
  ImportRunErrorCode,
  OutputTable,
} from './data-imports.types';
import { totalPagesOf } from '../common/utils/paging';

// ─── File type constants ─────────────────────────────────────────────────────

const ALLOWED_EXTENSIONS = new Set(['.csv', '.xlsx', '.xls']);
const ALLOWED_MIME_TYPES = new Set([
  'text/csv',
  'application/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/octet-stream', // Generic binary, allowed by extension check
]);
const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB

/** A failure with a code of its own. */
class ImportRunFailure extends Error {
  constructor(readonly code: ImportRunErrorCode, message: string) {
    super(message);
  }
}

const IMPORT_FAILED_MESSAGE = 'The import stopped because of a problem on the server. Try again.';
const TABLE_FAILED_MESSAGE = 'This table could not be converted.';

/**
 * What a person is told of a failed run. Only Knecta's own sentences: the text
 * of the storage, DuckDB, the file system or the library that reads the file
 * can hold an address, a path or a cell.
 */
function runFailure(error: unknown, config: ImportConfig | null): { errorCode: ImportRunErrorCode; errorMessage: string } {
  if (error instanceof ImportRunFailure || error instanceof ImportFileReadError) return { errorCode: error.code, errorMessage: error.message };
  if (error instanceof ImportFileContentError) {
    const missing = config?.sheets?.some(({ sheetName }) => error.message === sheetNotFound(sheetName));
    return { errorCode: 'import_failed', errorMessage: missing ? error.message : new ImportFileReadError('file_unreadable').message };
  }
  return { errorCode: 'import_failed', errorMessage: IMPORT_FAILED_MESSAGE };
}

/** How often the live view of a run looks at its row: for runs of another process, and for counts. */
const WATCH_INTERVAL_MS = 2000;

const LIVE_RUN_INCLUDE = {
  where: { status: { in: LIVE_IMPORT_RUN } },
  orderBy: { createdAt: 'desc' },
  take: 1,
  include: { createdByUser: JOB_STARTER_SELECT },
} satisfies Prisma.DataImport$runsArgs;

/** What a new run needs to know of its import, as it was before the run. */
interface RunContext {
  runId: string;
  userId: string;
  before: DataImport;
  /** The runs this one replaces. All of them ended. */
  replacedRunIds: string[];
}

interface ConvertedTable {
  tableName: string;
  sheetName?: string;
  localPath: string;
  rowCount: number;
  columns: Array<{ name: string; type: string }>;
}

/** The Parquet files of one run: each has its own folder, so a run never touches the files of another. */
const tablesPrefix = (importId: string, runId: string) => `data-imports/${importId}/tables/${runId}`;

/**
 * The imports a person may see and change (#1378): their own, and for an
 * administrator all. An import has no grants; other people reach its data by a
 * grant on its connection. Every read below takes it, so another person's
 * import is as one that does not exist.
 */
const importsOf = (person: PersonActor): { createdByUserId?: string } => {
  if (isAdministrator(person)) return {};
  // Prisma leaves `undefined` out of a filter: without an id it would match every import
  if (!person.id) throw new Error('Data imports were asked for a person without an id');
  return { createdByUserId: person.id };
};

@Injectable()
export class DataImportsService {
  private readonly logger = new Logger(DataImportsService.name);
  private readonly encryptionKey: Buffer;
  private readonly access: AccessService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(STORAGE_PROVIDER) private readonly storageProvider: StorageProvider,
    private readonly reader: ImportFileReader,
    private readonly liveRuns: LiveImportRunsService,
    @Optional() private readonly catalogCache?: CatalogListingCache,
    @Optional() access?: AccessService,
  ) {
    this.access = access ?? new AccessService(prisma);
    this.encryptionKey = getEncryptionKey();
  }

  // ─── Upload ──────────────────────────────────────────────────────────────

  /**
   * Upload a CSV or Excel file, auto-parse its structure, and create a
   * DataImport record in draft status. When `signal` is aborted before the file
   * is stored, nothing is kept; after that the import stays, seen or not.
   */
  async upload(
    file: { buffer: Buffer; filename: string; mimetype: string },
    userId: string,
    signal?: AbortSignal,
  ) {
    const { buffer, filename, mimetype } = file;

    // Validate extension
    const ext = this.getExtension(filename);
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new BadRequestException(
        `Unsupported file type '${ext}'. Allowed: .csv, .xlsx, .xls`,
      );
    }

    // Validate MIME type (permissive — extension is the primary guard)
    if (!ALLOWED_MIME_TYPES.has(mimetype)) {
      this.logger.warn(`An uploaded ${ext} file has an unexpected MIME type`);
    }

    // Validate size
    if (buffer.length > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `File too large: ${buffer.length} bytes. Max allowed: ${MAX_FILE_SIZE_BYTES} bytes`,
      );
    }

    const importId = randomUUID();
    const fileType = ext === '.csv' ? 'csv' : 'excel';
    const localFolder = join('/tmp', 'data-imports', importId);
    const localPath = join(localFolder, 'source', filename);
    const s3Key = `data-imports/${importId}/source/${filename}`;

    try {
      // Store locally in /tmp for fast subsequent parsing
      await mkdir(join(localFolder, 'source'), { recursive: true });
      await writeFile(localPath, buffer);
      await this.storageProvider.upload(s3Key, Readable.from(buffer), {
        mimeType: mimetype,
      });
      signal?.throwIfAborted();

      // Recorded before the first look into it: from here on the file is not lost, whatever happens to the request
      await this.prisma.dataImport.create({
        data: {
          id: importId,
          // Auto-generate name from filename (strip extension)
          name: filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim(),
          sourceFileName: filename,
          sourceFileType: fileType,
          sourceFileSizeBytes: BigInt(buffer.length),
          sourceStoragePath: s3Key,
          status: DataImportStatus.draft,
          createdByUserId: userId,
        },
      });
    } catch (error) {
      await rm(localFolder, { recursive: true, force: true });
      await this.storageProvider.delete(s3Key).catch((cause) => this.logger.warn(`Failed to delete an upload that was not kept (${errorKind(cause)})`));
      throw error;
    }

    const parseResult = await this.firstLook(importId, localPath, fileType);
    const dataImport = await this.prisma.dataImport.update({
      where: { id: importId },
      data: { parseResult: parseResult as object },
    });

    this.logger.log(`Import ${importId} created from a ${fileType} file`);
    return this.serializeImport(dataImport);
  }

  /** What is in an uploaded file, or why that is not known: the import can run without it. */
  private async firstLook(importId: string, path: string, fileType: 'csv' | 'excel'): Promise<CsvParseResult | ExcelParseResult | FailedParseResult> {
    try {
      return await this.reader.preview(path, fileType);
    } catch (error) {
      const { code, message } = error instanceof ImportFileReadError ? error : new ImportFileReadError('file_unreadable');
      this.logger.error(`The file of import ${importId} could not be read: ${code} (${errorKind(error)})`);
      return { type: fileType, error: message, errorCode: code };
    }
  }

  // ─── Retrieval ────────────────────────────────────────────────────────────

  /** The import, with its live run (or null): a page opened during a run shows it. */
  async getById(id: string, person: PersonActor) {
    const item = await this.prisma.dataImport.findUnique({
      where: { id, ...importsOf(person) },
      include: {
        _count: { select: { runs: true } },
        connection: { select: { id: true, name: true, dbType: true, options: true } },
        runs: LIVE_RUN_INCLUDE,
      },
    });

    if (!item) {
      throw new NotFoundException(`DataImport '${id}' not found`);
    }

    return (await this.asSeenBy(person, [this.withLiveRun(item)]))[0];
  }

  async list(query: ImportQueryDto, person: PersonActor) {
    const { page, pageSize, search, status, sortBy, sortOrder } = query;
    const skip = (page - 1) * pageSize;

    const filters: Prisma.DataImportWhereInput = {};

    if (search) {
      filters.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { sourceFileName: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (status) {
      filters.status = status;
    }
    const where = { AND: [filters, importsOf(person)] };

    const [items, total] = await Promise.all([
      this.prisma.dataImport.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { [sortBy]: sortOrder },
        include: {
          _count: { select: { runs: true } },
          connection: { select: { id: true, name: true, dbType: true, options: true } },
          runs: LIVE_RUN_INCLUDE,
        },
      }),
      this.prisma.dataImport.count({ where }),
    ]);

    return {
      items: await this.asSeenBy(person, items.map((item) => this.withLiveRun(item))),
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
    };
  }

  // ─── Preview ──────────────────────────────────────────────────────────────

  /**
   * Return the auto-detected parse result stored during upload.
   */
  async getPreview(id: string, person: PersonActor) {
    const item = await this.getById(id, person);
    return item.parseResult;
  }

  /**
   * Parse a specific Excel sheet range on demand.
   * Reads the source file from local cache or downloads from S3.
   */
  async getSheetPreview(id: string, dto: PreviewRequestDto, person: PersonActor, signal?: AbortSignal) {
    const item = await this.getById(id, person);

    if (item.sourceFileType !== 'excel') {
      throw new BadRequestException('Sheet preview is only available for Excel files');
    }

    try {
      return await this.reader.previewRange(
        () => this.localSourceFile(item.id, item.sourceFileName, item.sourceStoragePath),
        {
          sheetName: dto.sheetName,
          range: dto.range as { startRow: number; startCol: number } | undefined,
          hasHeader: dto.hasHeader,
          limit: dto.limit,
        },
        signal,
      );
    } catch (error) {
      if (error instanceof ImportFileReadError) {
        throw new UnprocessableEntityException({ code: error.code.toUpperCase(), message: error.message });
      }
      if (error instanceof ImportFileContentError) {
        const { code, message } = new ImportFileReadError('file_unreadable');
        throw new UnprocessableEntityException(
          error.message === sheetNotFound(dto.sheetName) ? { code: 'SHEET_NOT_FOUND', message: error.message } : { code: code.toUpperCase(), message },
        );
      }
      throw error;
    }
  }

  // ─── Update ───────────────────────────────────────────────────────────────

  async update(id: string, dto: UpdateImportDto, person: PersonActor) {
    await this.getById(id, person); // ensure exists

    const updateData: Record<string, unknown> = {};
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.config !== undefined) {
      updateData.config = dto.config;
      // When config changes, mark as pending (ready to execute)
      updateData.status = DataImportStatus.pending;
    }

    const updated = await this.prisma.dataImport.update({
      where: { id },
      data: updateData,
    });

    return (await this.asSeenBy(person, [this.serializeImport(updated)]))[0];
  }

  // ─── Delete ───────────────────────────────────────────────────────────────

  /**
   * The import, its files and its connections. A connection that belongs to
   * someone else by now stays: only its owner deletes it.
   */
  async delete(id: string, person: PersonActor) {
    const seen = await this.getById(id, person);
    // As stored: the answer leaves out a connection the person does not reach
    const item = await this.prisma.dataImport.findUnique({ where: { id, ...importsOf(person) }, select: { connectionId: true, outputTables: true } });
    if (!item) throw new NotFoundException(`DataImport '${id}' not found`);
    if (seen.liveRun) this.liveRuns.stop(seen.liveRun.id);
    const tables = (item.outputTables ?? []) as unknown as OutputTable[];
    const levels = await this.access.levelsOf(person, 'connection', [
      ...new Set([item.connectionId, ...tables.map((table) => table.connectionId)].filter((cid): cid is string => !!cid)),
    ]);

    // Delete all S3 objects for this import
    try {
      const deleted = await this.storageProvider.deleteByPrefix(`data-imports/${id}/`);
      this.logger.log(`Deleted ${deleted} S3 objects for import ${id}`);
    } catch (err) {
      this.logger.warn(`Failed to delete S3 objects for import ${id} (${errorKind(err)})`);
    }

    // Delete auto-created connections (derived from outputTables, legacy per-table pattern)
    if (tables.length > 0) {
      const connectionIds = tables
        .map((t) => t.connectionId)
        .filter((cid): cid is string => !!cid && cid !== item.connectionId && levels.get(cid) === 'owner');

      for (const connectionId of connectionIds) {
        try {
          await removeConnection(this.prisma, connectionId);
          this.logger.log(`Deleted legacy per-table connection ${connectionId} for import ${id}`);
        } catch (err) {
          this.logger.warn(`Failed to delete legacy connection ${connectionId} (${errorKind(err)})`);
        }
      }
    }

    // Delete import-level connection (if not referenced by semantic models)
    const importConnectionId = item.connectionId;
    if (importConnectionId && levels.get(importConnectionId) !== 'owner') {
      this.logger.log(`Keeping connection ${importConnectionId} of import ${id}: it has another owner`);
    } else if (importConnectionId) {
      const smCount = await this.prisma.semanticModel.count({
        where: modelsOnConnection(importConnectionId),
      });
      if (smCount === 0) {
        try {
          await removeConnection(this.prisma, importConnectionId);
          this.logger.log(`Deleted import connection ${importConnectionId} for import ${id}`);
        } catch (err) {
          this.logger.warn(`Failed to delete import connection ${importConnectionId} (${errorKind(err)})`);
        }
      } else {
        this.logger.log(
          `Keeping connection ${importConnectionId} — referenced by ${smCount} semantic model(s)`,
        );
      }
    }

    await this.prisma.dataImport.delete({ where: { id } });
    this.logger.log(`DataImport ${id} deleted`);
  }

  // ─── Runs ─────────────────────────────────────────────────────────────────

  /**
   * Creates a run and starts it in the background: it needs no other request.
   *
   * One live run per import (#818): the import row is locked while its runs are
   * checked and the new one is created, so of two requests at once one wins.
   * The import keeps the result of the run before, and its files and connection
   * stay as they are, until the new run has one of its own. A connection the
   * import has keeps its owner; a new one belongs to the person who runs it.
   */
  async createRun(dto: CreateImportRunDto, person: PersonActor): Promise<PublicImportRun> {
    const { importId } = dto;
    const { id: userId } = person;
    const mine = importsOf(person);
    const creation = this.liveRuns.creation();
    const { run, before, replacedRunIds } = await this.prisma.$transaction(async (tx) => {
      // Only an own import is waited for: the time of the 404 says nothing about another person's
      await tx.$executeRaw`SELECT 1 FROM data_imports WHERE id = ${importId}::uuid AND (${isAdministrator(person)}::boolean OR created_by_user_id = ${userId}::uuid) FOR UPDATE`;
      const before = await tx.dataImport.findUnique({ where: { id: importId, ...mine } });
      if (!before) throw new NotFoundException(`DataImport '${importId}' not found`);

      const live = await tx.dataImportRun.findFirst({ where: { importId, status: { in: LIVE_IMPORT_RUN } }, select: { id: true } });
      if (live || before.status === DataImportStatus.importing) {
        throw new ConflictException({
          code: 'IMPORT_RUN_IN_PROGRESS',
          message: 'This import is already running. Wait for it to end, or cancel it.',
          details: live ? { runId: live.id } : undefined,
        });
      }

      const replaced = await tx.dataImportRun.findMany({ where: { importId }, select: { id: true } });
      await tx.dataImportRun.deleteMany({ where: { importId } });
      await tx.dataImport.update({ where: { id: importId }, data: { status: DataImportStatus.importing, errorMessage: null } });
      const run = await tx.dataImportRun.create({
        data: { ...creation.row, importId, config: (before.config ?? {}) as object, createdByUserId: userId },
        include: { createdByUser: JOB_STARTER_SELECT },
      });
      return { run, before, replacedRunIds: (replaced ?? []).map(({ id }) => id) };
    });

    creation.start(run, (job, state) => this.runImport(job, state, { runId: run.id, userId, before, replacedRunIds }));
    this.logger.log(`Run ${run.id} started for import ${importId}`);
    return publicRun(run);
  }

  async getRun(runId: string, person: PersonActor): Promise<PublicImportRun> {
    const run = await this.findRun(runId, person);
    if (!run) {
      throw new NotFoundException(`DataImportRun '${runId}' not found`);
    }
    return run;
  }

  private async findRun(runId: string, person: PersonActor): Promise<PublicImportRun | null> {
    const run = await this.prisma.dataImportRun.findUnique({ where: { id: runId, import: importsOf(person) }, include: { createdByUser: JOB_STARTER_SELECT } });
    return run && publicRun(run);
  }

  /**
   * The live view of a run, for any number of clients: the run as it is now,
   * then its events, then how it ended. Returns after that, or when `signal` is
   * aborted. The run does not notice; one that has ended sends only its end.
   */
  async watchRun(runId: string, person: PersonActor, send: (event: DataImportStreamEvent) => void, signal: AbortSignal): Promise<void> {
    let wake = () => {};
    const onAbort = () => wake();
    /** The state sent last. */
    let sent: string | undefined;
    // An event of the worker is sent as it is, after the first view; the run is read again in any case
    const stopWatching = this.liveRuns.watch(runId, (event) => {
      if (event && sent !== undefined) send(event);
      wake();
    });
    signal.addEventListener('abort', onAbort);
    try {
      while (!signal.aborted) {
        // Before the read: a change during it is not missed
        const changed = new Promise<void>((resolve) => (wake = resolve));
        const run = await this.findRun(runId, person);
        if (signal.aborted) return;
        const live = run !== null && LIVE_IMPORT_RUN.includes(run.status);
        if (!live) {
          const dataImport = run && (await this.prisma.dataImport.findUnique({ where: { id: run.importId } }));
          return send(finalEvent(run, dataImport));
        }
        // A sign of life alone is no change
        const { updatedAt: _updatedAt, ...progress } = run.progress;
        const state = JSON.stringify(progress);
        if (state !== sent) send({ type: 'progress', data: run, timestamp: new Date().toISOString() });
        sent = state;

        const timer = setTimeout(() => wake(), WATCH_INTERVAL_MS);
        await changed;
        clearTimeout(timer);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      stopWatching();
    }
  }

  async listRuns(importId: string, query: RunQueryDto, person: PersonActor) {
    // Ensure import exists
    await this.getById(importId, person);

    const { page, pageSize, status } = query;
    const skip = (page - 1) * pageSize;

    const where: Record<string, unknown> = { importId };
    if (status) where.status = status;

    const [items, total] = await Promise.all([
      this.prisma.dataImportRun.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { createdByUser: JOB_STARTER_SELECT },
      }),
      this.prisma.dataImportRun.count({ where }),
    ]);

    return {
      items: items.map(publicRun),
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
    };
  }

  /**
   * Ends the run and its import at once, and takes the run from its worker. A
   * worker in this process stops now, also while it reads the file; one in
   * another process finds out with its next write or sign of life.
   */
  async cancelRun(runId: string, person: PersonActor) {
    const run = await this.getRun(runId, person); // ensure exists
    const notLive = () =>
      new ConflictException({ code: 'IMPORT_RUN_NOT_LIVE', message: 'This import run has already ended.' });
    if (!LIVE_IMPORT_RUN.includes(run.status)) throw notLive();

    try {
      const cancelled = await this.prisma.$transaction(async (tx) => {
        const row = await tx.dataImportRun.update({
          where: liveImportRun(runId),
          data: { status: DataImportRunStatus.cancelled, completedAt: new Date(), claimToken: null },
          include: { createdByUser: JOB_STARTER_SELECT },
        });
        await tx.dataImport.updateMany({
          where: waitingImport(run.importId),
          data: { status: DataImportStatus.failed, errorMessage: CANCELLED_MESSAGE },
        });
        return publicRun(row);
      });
      this.liveRuns.stop(runId);
      return cancelled;
    } catch (error) {
      // It ended since it was read
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw notLive();
      throw error;
    }
  }

  async deleteRun(runId: string, person: PersonActor) {
    const run = await this.getRun(runId, person);
    const deletableStatuses: DataImportRunStatus[] = [
      DataImportRunStatus.failed,
      DataImportRunStatus.cancelled,
    ];

    if (!deletableStatuses.includes(run.status)) {
      throw new BadRequestException(
        `Only failed or cancelled runs can be deleted. Run '${runId}' is '${run.status}'`,
      );
    }

    await this.prisma.dataImportRun.delete({ where: { id: runId } });
  }

  // ─── Execution pipeline ──────────────────────────────────────────────────

  /**
   * The work of a run (#823). Nobody waits for it and nothing depends on who
   * watches. Every write is conditional on this worker holding the run, and
   * each step proves it: a run that was cancelled, interrupted or deleted stops
   * here and leaves neither files, nor a connection, nor a ready import.
   */
  private async runImport(job: ImportJob, state: ImportJobState, context: RunContext): Promise<void> {
    const { runId, before } = context;
    const importId = before.id;
    const emit = (type: DataImportStreamEvent['type'], data: unknown) =>
      this.liveRuns.publish(runId, { type, data, timestamp: new Date().toISOString() });
    // Per run: a cancelled run can still be writing its last table when the next one starts
    const localDir = join('/tmp', 'data-imports', importId, 'runs', runId);
    let uploading = false;

    try {
      const { converted, tableCount } = await this.readAndConvert(job, state, before, localDir, emit);

      await job.stepStarted('uploading', converted.length);
      emit('phase_start', { phase: 'uploading', tableCount: converted.length });
      uploading = converted.length > 0;
      const uploaded: OutputTable[] = [];
      for (const { localPath, ...table } of converted) {
        await job.prove();
        const file = await readFile(localPath);
        const s3Key = `${tablesPrefix(importId, runId)}/${table.tableName}.parquet`;
        await this.storageProvider.upload(s3Key, Readable.from(file), { mimeType: 'application/octet-stream' });
        uploaded.push({ ...table, s3Key, sizeBytes: file.length });
        job.advance('uploading', uploaded.length);
      }
      await job.stepEnded('uploading', 'done');
      emit('phase_complete', { phase: 'uploading', uploadedCount: uploaded.length });

      await job.stepStarted('connecting');
      emit('phase_start', { phase: 'connecting', tableCount: uploaded.length });
      await job.stepEnded('connecting', 'done');
      const connectionId = await this.finish(job, context, uploaded, uploaded.length === tableCount);
      this.logger.log(`Import ${importId} run ${runId} completed: ${uploaded.length}/${tableCount} tables, ${state.rowsDone} rows`);

      uploading = false;
      await this.cleanupPreviousRun(before, connectionId);
    } catch (error) {
      // Whoever ended the run ended its import too, which may have a new run by now
      if (job.stopReason) throw error;
      await this.failRun(job, before, error);
    } finally {
      await rm(localDir, { recursive: true, force: true }).catch(() => undefined);
      if (uploading) await this.discardFiles(importId, runId);
      await this.discardLeftovers(context);
    }
  }

  /** `parsing` and `converting`: the rows come in batches from the process that read the file, so they never block a request. */
  private async readAndConvert(
    job: ImportJob,
    state: ImportJobState,
    dataImport: DataImport,
    localDir: string,
    emit: (type: DataImportStreamEvent['type'], data: unknown) => void,
  ): Promise<{ converted: ConvertedTable[]; tableCount: number }> {
    const config = (dataImport.config ?? {}) as ImportConfig;
    const fileType = dataImport.sourceFileType === 'csv' ? 'csv' : 'excel';
    await job.stepStarted('parsing');
    emit('phase_start', { phase: 'parsing' });

    return this.reader.read(
      () => this.localSourceFile(dataImport.id, dataImport.sourceFileName, dataImport.sourceStoragePath),
      { fileType, config, csvTableName: csvTableName(dataImport.name) },
      { signal: job.signal, onSheet: (done, total) => job.advance('parsing', done, total) },
      async ({ tables, sheetsWithoutData, rows }) => {
        state.sheetsWithoutData = sheetsWithoutData;
        await job.stepEnded('parsing', 'done');
        emit('phase_complete', { phase: 'parsing', tableCount: tables.length });

        await job.stepStarted('converting', tables.length);
        emit('phase_start', { phase: 'converting', tableCount: tables.length });
        if (tables.length === 0) {
          throw new ImportRunFailure('no_table_converted', `${config.sheets?.length ? 'The chosen sheets have' : 'This file has'} no data to import.`);
        }
        await mkdir(localDir, { recursive: true });

        const converted: ConvertedTable[] = [];
        for (const [index, { tableName, sheetName, columns, rowCount }] of tables.entries()) {
          await job.prove();
          emit('table_start', { tableName, index, total: tables.length });
          const localPath = join(localDir, `${tableName}.parquet`);
          let unfit: number[];
          try {
            ({ unfit } = await writeParquetBatches(rows(index), columns, localPath));
          } catch (error) {
            // Without its reader, no table can be read any more
            if (job.stopReason || error instanceof ImportFileReadError) throw error;
            this.logger.error(`Import ${dataImport.id}: table ${index + 1} of ${tables.length} could not be converted (${errorKind(error)})`);
            emit('table_error', { tableName, error: TABLE_FAILED_MESSAGE });
            // The other tables are still imported (partial import)
            continue;
          }
          state.rowsDone += rowCount;
          state.unfitValues += unfit.reduce((total, count) => total + count, 0);
          converted.push({
            tableName,
            sheetName,
            localPath,
            rowCount,
            columns: columns.map((column, i) => ({
              name: column.outputName,
              type: column.outputType,
              ...(unfit[i] ? { unfitValues: unfit[i] } : {}),
            })),
          });
          job.advance('converting', converted.length);
          emit('table_complete', {
            tableName,
            rowCount,
            index,
            total: tables.length,
            percentComplete: Math.round(((index + 1) / tables.length) * 100),
          });
        }
        if (converted.length === 0) {
          throw new ImportRunFailure('no_table_converted', 'None of the tables of this file could be converted.');
        }

        const failed = converted.length < tables.length;
        await job.stepEnded('converting', failed ? 'failed' : 'done', failed ? 'tables_failed' : undefined);
        emit('phase_complete', { phase: 'converting', convertedCount: converted.length });
        return { converted, tableCount: tables.length };
      },
    );
  }

  /**
   * The end of the run, its connection and the result of the import, together
   * and only while this worker holds the run. An import keeps its connection
   * over its runs, so what uses it reads the new files.
   */
  private async finish(job: ImportJob, { runId, userId, before }: RunContext, tables: OutputTable[], complete: boolean): Promise<string> {
    const region = this.configService.get<string>('storage.s3.region') ?? 'us-east-1';
    const secretAccessKey = this.configService.get<string>('storage.s3.secretAccessKey') ?? '';
    const access = {
      host: `s3.${region}.amazonaws.com`,
      port: 443,
      username: this.configService.get<string>('storage.s3.accessKeyId') || null,
      encryptedCredential: secretAccessKey ? encrypt(secretAccessKey, this.encryptionKey) : null,
      options: {
        bucket: this.configService.get<string>('storage.s3.bucket') ?? '',
        pathPrefix: tablesPrefix(before.id, runId),
        region,
      },
    };
    // Chosen here: a repeated write whose first commit was not confirmed makes no second connection
    const connectionId = before.connectionId ?? randomUUID();
    const sum = (key: 'rowCount' | 'sizeBytes') => BigInt(tables.reduce((total, table) => total + table[key], 0));

    const written = await job.end('completed', {
      alongside: async (tx) => {
        await tx.dataConnection.upsert({
          where: { id: connectionId },
          create: { id: connectionId, name: `Import: ${before.name}`, dbType: 's3', createdByUserId: userId, ownerUserId: userId, ...access },
          update: access,
        });
        // Before #823 the runs of an import shared one folder, and one that a semantic model used kept its connection to it
        await tx.dataConnection.updateMany({
          where: { dbType: 's3', options: { path: ['pathPrefix'], equals: `data-imports/${before.id}/tables` } },
          data: { options: access.options },
        });
        await tx.dataImport.update({
          where: { id: before.id },
          data: {
            status: complete ? DataImportStatus.ready : tables.length > 0 ? DataImportStatus.partial : DataImportStatus.failed,
            outputTables: tables.map((table) => ({ ...table, connectionId })) as unknown as object[],
            totalRowCount: sum('rowCount'),
            totalSizeBytes: sum('sizeBytes'),
            connectionId,
            errorMessage: null,
          },
        });
        return true;
      },
    });
    if (!written) {
      const errorMessage = 'The result of the import could not be saved. Try again.';
      await job.writeAlone(async (tx) => {
        const data = { status: DataImportRunStatus.failed, errorMessage, completedAt: new Date(), currentPhase: null };
        await tx.dataImportRun.update({ where: { id: runId }, data });
        await tx.dataImport.updateMany({ where: { id: before.id }, data: { status: DataImportStatus.failed, errorMessage } });
      });
      throw new ImportRunFailure('import_failed', errorMessage);
    }
    this.catalogCache?.evict(connectionId);
    return connectionId;
  }

  private async failRun(job: ImportJob, { id: importId, config }: Pick<DataImport, 'id' | 'config'>, error: unknown): Promise<void> {
    const { errorCode, errorMessage } = runFailure(error, config as ImportConfig | null);
    this.logger.error(`Import run ${job.id} failed: ${errorCode} (${errorKind(error)})`);
    await job.end('failed', {
      errorCode,
      set: { errorMessage },
      alongside: (tx) => tx.dataImport.updateMany({ where: { id: importId }, data: { status: DataImportStatus.failed, errorMessage } }),
    });
  }

  /** Deletes the files of a run that gave the import no result. Its end can have been written without an answer, so the import decides. */
  private async discardFiles(importId: string, runId: string): Promise<void> {
    const prefix = `${tablesPrefix(importId, runId)}/`;
    try {
      const dataImport = await this.prisma.dataImport.findUnique({ where: { id: importId }, select: { outputTables: true } });
      const tables = (dataImport?.outputTables ?? []) as unknown as OutputTable[];
      if (tables.some(({ s3Key }) => s3Key.startsWith(prefix))) return;
      await this.storageProvider.deleteByPrefix(prefix);
    } catch (error) {
      this.logger.warn(`Failed to delete the files of import run ${runId} (${errorKind(error)})`);
    }
  }

  /** A run whose process stopped could not delete its own files. The one that gave the current result keeps them. */
  private async discardLeftovers({ before, replacedRunIds }: RunContext): Promise<void> {
    for (const runId of replacedRunIds) await this.discardFiles(before.id, runId);
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /**
   * After a new run ended well: deletes what the one before made, by the import
   * as it was. Its connection is the one of the new run, unless it was made per
   * table, as older imports did.
   */
  private async cleanupPreviousRun(before: DataImport, connectionId?: string): Promise<void> {
    const tables = (before.outputTables ?? []) as unknown as OutputTable[];

    const old = new Set(tables.map((table) => table.connectionId));
    for (const id of old) {
      if (!id || id === before.connectionId || id === connectionId) continue;
      try {
        await removeConnection(this.prisma, id);
      } catch (err) {
        this.logger.warn(`Failed to delete legacy connection ${id} (${errorKind(err)})`);
      }
    }

    for (const { s3Key } of tables) {
      try {
        await this.storageProvider.delete(s3Key);
      } catch (err) {
        this.logger.warn(`Failed to delete a replaced table file of import ${before.id} (${errorKind(err)})`);
      }
    }
  }

  /** The path of the source file in the local cache, downloaded from S3 when it is not there. */
  private async localSourceFile(importId: string, filename: string, storagePath: string): Promise<string> {
    const dir = join('/tmp', 'data-imports', importId, 'source');
    const localPath = join(dir, filename);
    try {
      await access(localPath);
      return localPath;
    } catch {
      this.logger.log(`The file of import ${importId} is not in the local cache, downloading it`);
    }

    await mkdir(dir, { recursive: true });
    // Under its name only when it is whole
    const partial = join(dir, `${randomUUID()}.part`);
    try {
      await pipeline(await this.storageProvider.download(storagePath), createWriteStream(partial));
      await rename(partial, localPath);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    return localPath;
  }

  /**
   * Imports as their reader may see them. The options of the connection name
   * the bucket of Knecta's own storage: for administrators only. The creator
   * can lose the connection of an import (it was given to another owner): the
   * answer then says nothing of it.
   */
  private async asSeenBy(person: PersonActor, items: any[]): Promise<any[]> {
    if (isAdministrator(person)) return items;
    const connectionsOf = (item: any): string[] =>
      [item.connectionId, ...((item.outputTables ?? []) as OutputTable[]).map((table) => table.connectionId)].filter(Boolean);
    const ids = [...new Set(items.flatMap(connectionsOf))];
    if (ids.length === 0) return items;
    const levels = await this.access.levelsOf(person, 'connection', ids);
    return items.map((item) => {
      const reached = levels.has(item.connectionId);
      return {
        ...item,
        connectionId: reached ? item.connectionId : null,
        ...('connection' in item ? { connection: reached && item.connection ? { ...item.connection, options: null } : null } : {}),
        outputTables:
          item.outputTables?.map(({ connectionId, ...table }: OutputTable) => (connectionId && levels.has(connectionId) ? { ...table, connectionId } : table)) ?? null,
      };
    });
  }

  /** An import with its live run, or null. */
  private withLiveRun({ runs, ...dataImport }: any): any {
    return { ...this.serializeImport(dataImport), liveRun: runs?.[0] ? publicRun(runs[0]) : null };
  }

  /**
   * An import as the API returns it: with the tables a run would make, and with
   * BigInt fields as Number for JSON serialization.
   * Prisma returns BigInt for sourceFileSizeBytes, totalRowCount, totalSizeBytes,
   * but JSON.stringify cannot handle BigInt.
   */
  private serializeImport(record: any): any {
    return {
      ...record,
      plannedTables: plannedTables(record),
      sourceFileSizeBytes: record.sourceFileSizeBytes != null ? Number(record.sourceFileSizeBytes) : null,
      totalRowCount: record.totalRowCount != null ? Number(record.totalRowCount) : null,
      totalSizeBytes: record.totalSizeBytes != null ? Number(record.totalSizeBytes) : null,
    };
  }

  private getExtension(filename: string): string {
    const parts = filename.split('.');
    return parts.length > 1 ? `.${parts.at(-1)!.toLowerCase()}` : '';
  }
}
