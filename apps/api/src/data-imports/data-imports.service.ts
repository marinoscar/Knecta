import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataImportStatus, DataImportRunStatus, Prisma, type DataImportRun } from '@prisma/client';
import { randomUUID } from 'crypto';
import { mkdir, writeFile, readFile, access } from 'fs/promises';
import { join } from 'path';
import { Readable } from 'stream';
import * as XLSX from 'xlsx';
import { PrismaService } from '../prisma/prisma.service';
import {
  STORAGE_PROVIDER,
  StorageProvider,
} from '../storage/providers/storage-provider.interface';
import { removeConnection } from '../connections/connection-removal';
import { modelsOnConnection } from '../semantic-models/sources/source-rows';
import { encrypt, getEncryptionKey } from '../common/utils/encryption.util';
import { writeParquet } from '../common/utils/duckdb-writer';
import { DataImportsParser } from './data-imports.parser';
import { LEFT_BEHIND_MESSAGE } from '../common/jobs/live-rows';
import { liveImportRun, LiveImportRunsService, waitingImport } from './live-import-runs.service';
import { UpdateImportDto } from './dto/update-import.dto';
import { ImportQueryDto } from './dto/import-query.dto';
import { CreateImportRunDto } from './dto/create-run.dto';
import { RunQueryDto } from './dto/run-query.dto';
import { PreviewRequestDto } from './dto/preview-request.dto';
import {
  DataImportStreamEvent,
  ImportConfig,
  OutputTable,
  ColumnDefinition,
} from './data-imports.types';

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

/** The run ended while its worker ran (cancelled, interrupted, or deleted by a newer run): stop without writing over it. */
class ImportRunEndedError extends Error {}

/** A run without the columns of its worker (#819). */
function publicRun({ claimToken: _claimToken, heartbeatAt: _heartbeatAt, ...run }: DataImportRun) {
  return run;
}

@Injectable()
export class DataImportsService {
  private readonly logger = new Logger(DataImportsService.name);
  private readonly encryptionKey: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(STORAGE_PROVIDER) private readonly storageProvider: StorageProvider,
    private readonly parser: DataImportsParser,
    private readonly liveRuns: LiveImportRunsService,
  ) {
    this.encryptionKey = getEncryptionKey();
  }

  // ─── Upload ──────────────────────────────────────────────────────────────

  /**
   * Upload a CSV or Excel file, auto-parse its structure, and create a
   * DataImport record in draft status.
   */
  async upload(
    file: { buffer: Buffer; filename: string; mimetype: string },
    userId: string,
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
      this.logger.warn(`Unexpected MIME type '${mimetype}' for file '${filename}'`);
    }

    // Validate size
    if (buffer.length > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `File too large: ${buffer.length} bytes. Max allowed: ${MAX_FILE_SIZE_BYTES} bytes`,
      );
    }

    const importId = randomUUID();

    // Store locally in /tmp for fast subsequent parsing
    const localDir = join('/tmp', 'data-imports', importId, 'source');
    await mkdir(localDir, { recursive: true });
    const localPath = join(localDir, filename);
    await writeFile(localPath, buffer);

    // Upload to S3
    const s3Key = `data-imports/${importId}/source/${filename}`;
    await this.storageProvider.upload(s3Key, Readable.from(buffer), {
      mimeType: mimetype,
    });

    // Determine file type from extension
    const fileType = ext === '.csv' ? 'csv' : 'excel';

    // Auto-parse
    let parseResult: object;
    try {
      if (fileType === 'csv') {
        parseResult = this.parser.parseCsv(buffer);
      } else {
        parseResult = this.parser.parseExcelSheets(buffer);
      }
    } catch (err) {
      this.logger.error(`Failed to parse file '${filename}': ${String(err)}`);
      parseResult = { type: fileType, error: 'Parse failed — review file manually' };
    }

    // Auto-generate name from filename (strip extension)
    const autoName = filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();

    // Create DataImport record
    const dataImport = await this.prisma.dataImport.create({
      data: {
        id: importId,
        name: autoName,
        sourceFileName: filename,
        sourceFileType: fileType,
        sourceFileSizeBytes: BigInt(buffer.length),
        sourceStoragePath: s3Key,
        status: DataImportStatus.draft,
        parseResult: parseResult as object,
        createdByUserId: userId,
      },
    });

    this.logger.log(`Import ${importId} created from file '${filename}'`);
    return this.serializeImport(dataImport);
  }

  // ─── Retrieval ────────────────────────────────────────────────────────────

  async getById(id: string) {
    const item = await this.prisma.dataImport.findUnique({
      where: { id },
      include: {
        _count: { select: { runs: true } },
        connection: { select: { id: true, name: true, dbType: true, options: true } },
      },
    });

    if (!item) {
      throw new NotFoundException(`DataImport '${id}' not found`);
    }

    return this.serializeImport(item);
  }

  async list(query: ImportQueryDto) {
    const { page, pageSize, search, status, sortBy, sortOrder } = query;
    const skip = (page - 1) * pageSize;

    const where: Record<string, unknown> = {};

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { sourceFileName: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (status) {
      where.status = status;
    }

    const [items, total] = await Promise.all([
      this.prisma.dataImport.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { [sortBy]: sortOrder },
        include: {
          _count: { select: { runs: true } },
          connection: { select: { id: true, name: true, dbType: true, options: true } },
        },
      }),
      this.prisma.dataImport.count({ where }),
    ]);

    return {
      items: items.map((item) => this.serializeImport(item)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  // ─── Preview ──────────────────────────────────────────────────────────────

  /**
   * Return the auto-detected parse result stored during upload.
   */
  async getPreview(id: string) {
    const item = await this.getById(id);
    return item.parseResult;
  }

  /**
   * Parse a specific Excel sheet range on demand.
   * Reads the source file from local cache or downloads from S3.
   */
  async getSheetPreview(id: string, dto: PreviewRequestDto) {
    const item = await this.getById(id);

    if (item.sourceFileType !== 'excel') {
      throw new BadRequestException('Sheet preview is only available for Excel files');
    }

    const buffer = await this.readSourceFile(item.id, item.sourceFileName, item.sourceStoragePath);

    const result = this.parser.parseExcelRange(
      buffer,
      dto.sheetName,
      dto.range as { startRow: number; startCol: number } | undefined,
      dto.hasHeader,
      dto.limit,
    );

    return result;
  }

  // ─── Update ───────────────────────────────────────────────────────────────

  async update(id: string, dto: UpdateImportDto) {
    await this.getById(id); // ensure exists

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

    return this.serializeImport(updated);
  }

  // ─── Delete ───────────────────────────────────────────────────────────────

  async delete(id: string) {
    const item = await this.getById(id);

    // Delete all S3 objects for this import
    try {
      const deleted = await this.storageProvider.deleteByPrefix(`data-imports/${id}/`);
      this.logger.log(`Deleted ${deleted} S3 objects for import ${id}`);
    } catch (err) {
      this.logger.warn(`Failed to delete S3 objects for import ${id}: ${String(err)}`);
    }

    // Delete auto-created connections (derived from outputTables, legacy per-table pattern)
    const outputTables = item.outputTables as OutputTable[] | null;
    if (outputTables && outputTables.length > 0) {
      const connectionIds = outputTables
        .map((t) => t.connectionId)
        .filter((cid): cid is string => !!cid && cid !== (item as any).connectionId);

      for (const connectionId of connectionIds) {
        try {
          await removeConnection(this.prisma, connectionId);
          this.logger.log(`Deleted legacy per-table connection ${connectionId} for import ${id}`);
        } catch (err) {
          this.logger.warn(`Failed to delete legacy connection ${connectionId}: ${String(err)}`);
        }
      }
    }

    // Delete import-level connection (if not referenced by semantic models)
    const importConnectionId = (item as any).connectionId as string | null | undefined;
    if (importConnectionId) {
      const smCount = await this.prisma.semanticModel.count({
        where: modelsOnConnection(importConnectionId),
      });
      if (smCount === 0) {
        try {
          await removeConnection(this.prisma, importConnectionId);
          this.logger.log(`Deleted import connection ${importConnectionId} for import ${id}`);
        } catch (err) {
          this.logger.warn(`Failed to delete import connection ${importConnectionId}: ${String(err)}`);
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

  async createRun(dto: CreateImportRunDto, userId: string) {
    const item = await this.getById(dto.importId);

    const allowedStatuses: DataImportStatus[] = [
      DataImportStatus.draft,
      DataImportStatus.pending,
      DataImportStatus.failed,
      DataImportStatus.ready,
      DataImportStatus.partial,
    ];

    if (!allowedStatuses.includes(item.status)) {
      throw new ConflictException(
        `Import '${dto.importId}' is in status '${item.status}' and cannot be re-run`,
      );
    }

    // Clean up artifacts from any previous run before creating a new one
    await this.cleanupPreviousRun(item);

    const run = await this.prisma.dataImportRun.create({
      data: {
        importId: dto.importId,
        status: DataImportRunStatus.pending,
        config: (item.config ?? {}) as object,
        createdByUserId: userId,
      },
    });

    this.logger.log(`Run ${run.id} created for import ${dto.importId}`);
    return publicRun(run);
  }

  async getRun(runId: string) {
    const run = await this.prisma.dataImportRun.findUnique({ where: { id: runId } });
    if (!run) {
      throw new NotFoundException(`DataImportRun '${runId}' not found`);
    }
    return publicRun(run);
  }

  async listRuns(importId: string, query: RunQueryDto) {
    // Ensure import exists
    await this.getById(importId);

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
      }),
      this.prisma.dataImportRun.count({ where }),
    ]);

    return {
      items: items.map(publicRun),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async cancelRun(runId: string) {
    const run = await this.getRun(runId);
    const cancellableStatuses: DataImportRunStatus[] = [
      DataImportRunStatus.pending,
      DataImportRunStatus.parsing,
      DataImportRunStatus.converting,
      DataImportRunStatus.uploading,
      DataImportRunStatus.connecting,
    ];

    if (!cancellableStatuses.includes(run.status)) {
      throw new BadRequestException(
        `Run '${runId}' cannot be cancelled in status '${run.status}'`,
      );
    }

    try {
      return publicRun(
        await this.prisma.dataImportRun.update({ where: liveImportRun(runId), data: { status: DataImportRunStatus.cancelled } }),
      );
    } catch (error) {
      // It ended since it was read
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new BadRequestException(`Run '${runId}' has already ended`);
      }
      throw error;
    }
  }

  async deleteRun(runId: string) {
    const run = await this.getRun(runId);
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

  /**
   * Atomic transition from pending → parsing.
   * Returns true if this process successfully claimed the run.
   */
  async claimRun(runId: string): Promise<boolean> {
    return this.liveRuns.claim(runId);
  }

  /** Every write of the worker is conditional on the run being live (#819). */
  private async updateLiveRun(client: Prisma.TransactionClient, runId: string, data: Prisma.DataImportRunUpdateManyMutationInput): Promise<void> {
    const { count } = await client.dataImportRun.updateMany({ where: liveImportRun(runId), data });
    if (count === 0) throw new ImportRunEndedError();
  }

  private enterPhase(runId: string, phase: DataImportRunStatus): Promise<void> {
    return this.updateLiveRun(this.prisma, runId, { currentPhase: phase, status: phase });
  }

  // ─── Execution pipeline ──────────────────────────────────────────────────

  /**
   * Execute the full import pipeline for a given run.
   * Called from the stream controller after the run has been claimed; the run
   * gives signs of life until this returns (#819).
   */
  async executeImport(
    runId: string,
    emitEvent: (event: DataImportStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await this.runImport(runId, emitEvent, signal);
    } finally {
      this.liveRuns.release(runId);
    }
  }

  private async runImport(
    runId: string,
    emitEvent: (event: DataImportStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const emit = (
      type: DataImportStreamEvent['type'],
      data?: unknown,
    ) => {
      emitEvent({ type, data, timestamp: new Date().toISOString() });
    };

    const run = await this.getRun(runId);
    const dataImport = await this.getById(run.importId);
    const importConfig = (dataImport.config ?? {}) as ImportConfig;

    emit('run_start', { runId, importId: dataImport.id, name: dataImport.name });

    try {
      // ── Phase 1: Parsing ────────────────────────────────────────────────
      if (signal.aborted) throw new Error('Cancelled');

      await this.enterPhase(runId, DataImportRunStatus.parsing);
      emit('phase_start', { phase: 'parsing' });

      const buffer = await this.readSourceFile(
        dataImport.id,
        dataImport.sourceFileName,
        dataImport.sourceStoragePath,
      );

      let tables: Array<{
        tableName: string;
        sheetName?: string;
        headerRow: string[];
        rows: unknown[][];
        columns: ColumnDefinition[];
      }>;

      if (dataImport.sourceFileType === 'csv') {
        // CSV → single table
        const parsed = this.parser.parseCsv(buffer, {
          delimiter: importConfig.delimiter,
          hasHeader: importConfig.hasHeader,
          encoding: importConfig.encoding,
          skipRows: importConfig.skipRows,
        });

        // All data rows (not just the 100-row sample) — re-read full file
        const wb = XLSX.read(buffer.toString('utf8').replace(/^\ufeff/, ''), {
          type: 'string',
          FS: parsed.detectedDelimiter,
        });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const allRows: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
          header: 1,
          defval: null,
        });
        const dataRows = allRows.slice((importConfig.skipRows ?? 0) + (parsed.hasHeader ? 1 : 0));

        const headerRow = parsed.columns.map((c) => c.name);
        const safeName = this.toSafeIdentifier(dataImport.name) || 'data';

        tables = [
          {
            tableName: safeName,
            headerRow,
            rows: dataRows,
            columns: (importConfig.columns as ColumnDefinition[] | undefined) ?? [],
          },
        ];
      } else {
        // Excel → one table per sheet
        const sheetConfigs = importConfig.sheets ? [...importConfig.sheets] : [];

        if (sheetConfigs.length === 0) {
          // No explicit config — import all sheets
          const parsed = this.parser.parseExcelSheets(buffer);
          for (const sheet of parsed.sheets) {
            const result = this.parser.parseExcelRange(buffer, sheet.name, undefined, true, 99999);
            sheetConfigs.push({
              sheetName: sheet.name,
              hasHeader: true,
              columns: result.detectedTypes.map((t) => ({
                sourceName: t.name,
                outputName: t.name,
                outputType: t.type as ColumnDefinition['outputType'],
                include: true,
              })),
            });
          }
        }

        tables = [];
        for (const sheetConfig of sheetConfigs) {
          const result = this.parser.parseExcelRange(
            buffer,
            sheetConfig.sheetName,
            sheetConfig.range,
            sheetConfig.hasHeader,
            99999,
          );

          const headerRow = result.columns.map((c) => c.name);
          const safeName = sheetConfig.tableName || this.toSafeIdentifier(sheetConfig.sheetName);

          tables.push({
            tableName: safeName,
            sheetName: sheetConfig.sheetName,
            headerRow,
            rows: result.rows,
            columns: (sheetConfig.columns as ColumnDefinition[] | undefined) ?? [],
          });
        }
      }

      emit('phase_complete', { phase: 'parsing', tableCount: tables.length });

      // ── Phase 2: Converting to Parquet ───────────────────────────────────
      if (signal.aborted) throw new Error('Cancelled');

      await this.enterPhase(runId, DataImportRunStatus.converting);
      emit('phase_start', { phase: 'converting', tableCount: tables.length });

      const localParquetDir = join('/tmp', 'data-imports', dataImport.id, 'tables');
      await mkdir(localParquetDir, { recursive: true });

      const convertedTables: Array<{
        tableName: string;
        sheetName?: string;
        localPath: string;
        rowCount: number;
        columns: Array<{ name: string; type: string }>;
      }> = [];

      for (let i = 0; i < tables.length; i++) {
        const table = tables[i];
        if (signal.aborted) throw new Error('Cancelled');

        emit('table_start', {
          tableName: table.tableName,
          index: i,
          total: tables.length,
        });

        try {
          // Apply column overrides / type detection
          const useOverrides = table.columns.length > 0;
          const detectedTypes = useOverrides
            ? []
            : this.parser.detectColumnTypes(table.headerRow, table.rows.slice(0, 100));

          const effectiveColumns: ColumnDefinition[] = useOverrides
            ? table.columns
            : table.headerRow.map((name, idx) => ({
                sourceName: name,
                outputName: name,
                outputType: (detectedTypes[idx]?.type ?? 'VARCHAR') as ColumnDefinition['outputType'],
                include: true,
              }));

          const { columns: writerCols, rows: writerRows } = this.parser.prepareForParquet(
            table.headerRow,
            table.rows,
            effectiveColumns,
          );

          const localPath = join(localParquetDir, `${table.tableName}.parquet`);
          await writeParquet(writerRows, writerCols, localPath);

          const rowCount = writerRows.length;
          convertedTables.push({
            tableName: table.tableName,
            sheetName: table.sheetName,
            localPath,
            rowCount,
            columns: writerCols.map((c) => ({ name: c.outputName, type: c.outputType })),
          });

          emit('table_complete', {
            tableName: table.tableName,
            rowCount,
            index: i,
            total: tables.length,
            percentComplete: Math.round(((i + 1) / tables.length) * 100),
          });
        } catch (tableErr) {
          const msg = tableErr instanceof Error ? tableErr.message : String(tableErr);
          this.logger.error(`Failed converting table '${table.tableName}': ${msg}`);
          emit('table_error', { tableName: table.tableName, error: msg });
          // Continue with remaining tables (partial import)
        }
      }

      emit('phase_complete', { phase: 'converting', convertedCount: convertedTables.length });

      // ── Phase 3: Uploading to S3 ──────────────────────────────────────────
      if (signal.aborted) throw new Error('Cancelled');

      await this.enterPhase(runId, DataImportRunStatus.uploading);
      emit('phase_start', { phase: 'uploading', tableCount: convertedTables.length });

      const uploadedTables: Array<{
        tableName: string;
        sheetName?: string;
        s3Key: string;
        rowCount: number;
        sizeBytes: number;
        columns: Array<{ name: string; type: string }>;
      }> = [];

      for (const ct of convertedTables) {
        if (signal.aborted) throw new Error('Cancelled');

        const parquetBuffer = await readFile(ct.localPath);
        const s3Key = `data-imports/${dataImport.id}/tables/${ct.tableName}.parquet`;

        await this.storageProvider.upload(
          s3Key,
          Readable.from(parquetBuffer),
          { mimeType: 'application/octet-stream' },
        );

        uploadedTables.push({
          tableName: ct.tableName,
          sheetName: ct.sheetName,
          s3Key,
          rowCount: ct.rowCount,
          sizeBytes: parquetBuffer.length,
          columns: ct.columns,
        });
      }

      emit('phase_complete', { phase: 'uploading', uploadedCount: uploadedTables.length });

      // ── Phase 4: Creating S3 connections ─────────────────────────────────
      if (signal.aborted) throw new Error('Cancelled');

      await this.enterPhase(runId, DataImportRunStatus.connecting);
      emit('phase_start', { phase: 'connecting', tableCount: uploadedTables.length });

      const bucket = this.configService.get<string>('storage.s3.bucket') ?? '';
      const region = this.configService.get<string>('storage.s3.region') ?? 'us-east-1';
      const accessKeyId = this.configService.get<string>('storage.s3.accessKeyId') ?? '';
      const secretAccessKey = this.configService.get<string>('storage.s3.secretAccessKey') ?? '';

      // Encrypt the secret access key for storage
      const encryptedCredential = secretAccessKey
        ? encrypt(secretAccessKey, this.encryptionKey)
        : null;

      // Phase 4: Create single import-level S3 connection
      const connectionData: Prisma.DataConnectionUncheckedCreateInput = {
        name: `Import: ${dataImport.name}`,
        dbType: 's3',
        host: `s3.${region}.amazonaws.com`,
        port: 443,
        username: accessKeyId || null,
        encryptedCredential,
        options: {
          bucket,
          pathPrefix: `data-imports/${dataImport.id}/tables`,
          region,
        },
        createdByUserId: run.createdByUserId,
      };

      const toOutputTables = (connectionId: string): OutputTable[] =>
        uploadedTables.map((ut) => ({
          tableName: ut.tableName,
          sheetName: ut.sheetName,
          s3Key: ut.s3Key,
          rowCount: ut.rowCount,
          sizeBytes: ut.sizeBytes,
          connectionId,
          columns: ut.columns,
        }));

      // ── Finalize ──────────────────────────────────────────────────────────
      const totalRowCount = uploadedTables.reduce((sum, t) => sum + t.rowCount, 0);
      const totalSizeBytes = uploadedTables.reduce((sum, t) => sum + t.sizeBytes, 0);

      const finalStatus =
        uploadedTables.length === tables.length
          ? DataImportStatus.ready
          : uploadedTables.length > 0
          ? DataImportStatus.partial
          : DataImportStatus.failed;

      // Together, and only while the run is live: a run that was ended meanwhile
      // keeps its end, and leaves neither a connection nor a ready import
      await this.prisma.$transaction(async (tx) => {
        await this.updateLiveRun(tx, runId, {
          status: DataImportRunStatus.completed,
          currentPhase: null,
          completedAt: new Date(),
          progress: {
            totalTables: tables.length,
            completedTables: uploadedTables.length,
            totalRows: totalRowCount,
            totalBytes: totalSizeBytes,
          },
        });
        const connection = await tx.dataConnection.create({ data: connectionData });
        await tx.dataImport.update({
          where: { id: dataImport.id },
          data: {
            status: finalStatus,
            outputTables: toOutputTables(connection.id) as unknown as object[],
            totalRowCount: BigInt(totalRowCount),
            totalSizeBytes: BigInt(totalSizeBytes),
            connectionId: connection.id,
            errorMessage: null,
          },
        });
      });

      emit('phase_complete', { phase: 'connecting', connectionCount: 1 });

      emit('run_complete', {
        importId: dataImport.id,
        runId,
        status: finalStatus,
        totalTables: uploadedTables.length,
        totalRows: totalRowCount,
        totalBytes: totalSizeBytes,
      });

      this.logger.log(
        `Import ${dataImport.id} run ${runId} completed: ${uploadedTables.length}/${tables.length} tables, ${totalRowCount} rows`,
      );
    } catch (err) {
      if (err instanceof ImportRunEndedError) return this.stopEndedRun(runId, run.importId, emit);
      const message = err instanceof Error ? err.message : String(err);
      const isCancelled = message === 'Cancelled' || signal.aborted;

      this.logger.error(`Import run ${runId} failed: ${message}`);

      const failedRunStatus = isCancelled
        ? DataImportRunStatus.cancelled
        : DataImportRunStatus.failed;

      try {
        await this.prisma.$transaction(async (tx) => {
          await this.updateLiveRun(tx, runId, { status: failedRunStatus, errorMessage: message, completedAt: new Date() });
          await tx.dataImport.update({
            where: { id: run.importId },
            data: { status: DataImportStatus.failed, errorMessage: message },
          });
        });
      } catch (writeError) {
        if (writeError instanceof ImportRunEndedError) return this.stopEndedRun(runId, run.importId, emit);
        throw writeError;
      }

      emit('run_error', { runId, error: message, cancelled: isCancelled });
    }
  }

  /** The run was ended by someone else while it worked: tells the browser, and gives an import whose run was cancelled its end. */
  private async stopEndedRun(
    runId: string,
    importId: string,
    emit: (type: DataImportStreamEvent['type'], data?: unknown) => void,
  ): Promise<void> {
    const ended = await this.prisma.dataImportRun.findUnique({ where: { id: runId }, select: { status: true, errorMessage: true } });
    const cancelled = ended?.status === DataImportRunStatus.cancelled;
    this.logger.warn(`Import run ${runId} had already ended (${ended?.status ?? 'deleted'}); stopped`);
    if (cancelled) {
      await this.prisma.dataImport.updateMany({
        where: waitingImport(importId),
        data: { status: DataImportStatus.failed, errorMessage: 'Cancelled' },
      });
    }
    const error = cancelled ? 'Cancelled' : (ended?.errorMessage ?? LEFT_BEHIND_MESSAGE.interrupted);
    emit('run_error', { runId, error, cancelled });
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /**
   * Clean up previous run artifacts before creating a new one.
   * Deletes old runs, connections (unless referenced by semantic models),
   * S3 parquet files, and resets import state.
   */
  private async cleanupPreviousRun(dataImport: any): Promise<void> {
    // 1. Delete all existing run records for this import
    const deletedRuns = await this.prisma.dataImportRun.deleteMany({
      where: { importId: dataImport.id },
    });
    if (deletedRuns.count > 0) {
      this.logger.log(`Deleted ${deletedRuns.count} previous run(s) for import ${dataImport.id}`);
    }

    // 2. Delete import-level connection (if not referenced by semantic models)
    if (dataImport.connectionId) {
      const smCount = await this.prisma.semanticModel.count({
        where: modelsOnConnection(dataImport.connectionId),
      });
      if (smCount > 0) {
        this.logger.log(
          `Connection ${dataImport.connectionId} is used by ${smCount} semantic model(s), keeping it`,
        );
      } else {
        try {
          await removeConnection(this.prisma, dataImport.connectionId);
          this.logger.log(`Deleted import connection ${dataImport.connectionId}`);
        } catch (err) {
          this.logger.warn(
            `Failed to delete import connection ${dataImport.connectionId}: ${String(err)}`,
          );
        }
      }
    }

    // 3. Delete per-table connections from outputTables (legacy imports)
    const outputTables = dataImport.outputTables as any[] | null;
    if (outputTables && outputTables.length > 0) {
      const connectionIds = [
        ...new Set(
          outputTables
            .map((t: any) => t.connectionId)
            .filter(
              (cid: any): cid is string => !!cid && cid !== dataImport.connectionId,
            ),
        ),
      ];
      for (const connectionId of connectionIds) {
        try {
          await removeConnection(this.prisma, connectionId);
        } catch (err) {
          this.logger.warn(`Failed to delete legacy connection ${connectionId}: ${String(err)}`);
        }
      }
    }

    // 4. Delete S3 parquet files (keep source file)
    try {
      const deleted = await this.storageProvider.deleteByPrefix(
        `data-imports/${dataImport.id}/tables/`,
      );
      this.logger.log(`Deleted ${deleted} S3 table files for import ${dataImport.id}`);
    } catch (err) {
      this.logger.warn(`Failed to delete S3 table files: ${String(err)}`);
    }

    // 5. Reset import state
    await this.prisma.dataImport.update({
      where: { id: dataImport.id },
      data: {
        outputTables: null as any,
        totalRowCount: null,
        totalSizeBytes: null,
        connectionId: null,
        status: DataImportStatus.pending,
        errorMessage: null,
      },
    });
  }

  /**
   * Read the source file from local cache; fall back to downloading from S3.
   */
  private async readSourceFile(
    importId: string,
    filename: string,
    storagePath: string,
  ): Promise<Buffer> {
    const localPath = join('/tmp', 'data-imports', importId, 'source', filename);

    try {
      await access(localPath);
      return readFile(localPath);
    } catch {
      // Not cached — download from S3
      this.logger.log(`Cache miss for ${localPath}, downloading from S3`);
      const stream = await this.storageProvider.download(storagePath);
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', resolve);
        stream.on('error', reject);
      });
      const buffer = Buffer.concat(chunks);

      // Cache locally for subsequent calls
      const dir = join('/tmp', 'data-imports', importId, 'source');
      await mkdir(dir, { recursive: true });
      await writeFile(localPath, buffer);

      return buffer;
    }
  }

  /**
   * Convert BigInt fields to Number for JSON serialization.
   * Prisma returns BigInt for sourceFileSizeBytes, totalRowCount, totalSizeBytes,
   * but JSON.stringify cannot handle BigInt.
   */
  private serializeImport(record: any): any {
    return {
      ...record,
      sourceFileSizeBytes: record.sourceFileSizeBytes != null ? Number(record.sourceFileSizeBytes) : null,
      totalRowCount: record.totalRowCount != null ? Number(record.totalRowCount) : null,
      totalSizeBytes: record.totalSizeBytes != null ? Number(record.totalSizeBytes) : null,
    };
  }

  private getExtension(filename: string): string {
    const parts = filename.split('.');
    return parts.length > 1 ? `.${parts.at(-1)!.toLowerCase()}` : '';
  }

  /**
   * Convert a human-readable name to a safe SQL identifier.
   * Keeps alphanumeric chars and underscores, collapses spaces to underscores.
   */
  private toSafeIdentifier(name: string): string {
    return name
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_]/g, '')
      .replace(/^_+|_+$/g, '')
      .slice(0, 63);
  }
}
