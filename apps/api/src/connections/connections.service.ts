import {
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAdministrator, type PersonActor } from '../access/access-actor';
import { itemNotFound } from '../access/access-items';
import { AccessService, type ItemAccess } from '../access/access.service';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateConnectionDto } from './dto/create-connection.dto';
import { UpdateConnectionDto } from './dto/update-connection.dto';
import { ConnectionQueryDto } from './dto/connection-query.dto';
import { TestConnectionDto } from './dto/test-connection.dto';
import { encrypt, decrypt, getEncryptionKey } from '../common/utils/encryption.util';
import { getDriver, supportsDiscovery, ConnectionParams } from './drivers';
import { connectionSettingsRestricted, mayChangeConnectionSettings, mayCreateConnections, type ConnectionPerson } from './connection-creation.guard';
import { assertCredentialStays, changedSettings, importConnections, type ConnectionSetting, type ImportCandidate } from './connection-settings';
import { connectionFor } from './connection-view';
import { assertConnectionNotInUse, removeConnection } from './connection-removal';
import { WarehouseConnectionPool } from './pool/warehouse-connection-pool.service';
import { CatalogListingCache } from './catalog-cache/catalog-listing-cache.service';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { commitWithinBudget } from '../common/request-budget';
import { totalPagesOf } from '../common/utils/paging';

/** A blank text is no value (null); undefined leaves a stored value alone. */
function blankToNull(value: string | null | undefined): string | null | undefined {
  return typeof value === 'string' && value.trim() === '' ? null : value;
}

@Injectable()
export class ConnectionsService {
  private readonly logger = new Logger(ConnectionsService.name);
  private encryptionKey: Buffer;
  private readonly access: AccessService;
  private readonly settings: SystemSettingsService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly warehousePool?: WarehouseConnectionPool,
    @Optional() private readonly catalogCache?: CatalogListingCache,
    @Optional() access?: AccessService,
    @Optional() settings?: SystemSettingsService,
  ) {
    this.access = access ?? new AccessService(prisma);
    this.settings = settings ?? new SystemSettingsService(prisma);
    this.encryptionKey = getEncryptionKey();
  }

  /**
   * List the data connections the person has access to, with pagination and filtering
   */
  async list(query: ConnectionQueryDto, person: PersonActor) {
    const { page, pageSize, search, dbType, sortBy, sortOrder } = query;
    const skip = (page - 1) * pageSize;

    const filters: Prisma.DataConnectionWhereInput = {};

    if (search) {
      filters.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (dbType) {
      filters.dbType = dbType;
    }
    const where = { AND: [filters, this.access.where(person, 'connection')] };

    // Execute query
    const [items, total] = await Promise.all([
      this.prisma.dataConnection.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { [sortBy]: sortOrder },
      }),
      this.prisma.dataConnection.count({ where }),
    ]);

    return {
      items: items.map((connection) => this.mapConnection(connection)),
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
    };
  }

  /** Whether `POST /api/connections` would take a connection from this person now: the permission and the switch. */
  async canCreate(person: ConnectionPerson): Promise<boolean> {
    return !!person.permissions?.includes(PERMISSIONS.CONNECTIONS_WRITE) && (await mayCreateConnections(person, this.settings));
  }

  /**
   * Get connection by ID
   */
  async getById(id: string) {
    const connection = await this.prisma.dataConnection.findUnique({
      where: { id },
    });

    if (!connection) {
      throw itemNotFound('connection', id);
    }

    return this.mapConnection(connection);
  }

  /**
   * Create a new connection
   */
  async create(dto: CreateConnectionDto, userId: string) {
    // Encrypt password if provided
    let encryptedCredential: string | null = null;
    if (dto.password) {
      encryptedCredential = encrypt(dto.password, this.encryptionKey);
    }

    // Create connection
    const connection = await this.prisma.dataConnection.create({
      data: {
        name: dto.name,
        description: blankToNull(dto.description),
        dbType: dto.dbType,
        host: dto.host,
        port: dto.port,
        databaseName: blankToNull(dto.databaseName),
        username: blankToNull(dto.username),
        encryptedCredential,
        useSsl: dto.useSsl,
        options: dto.options as any,
        createdByUserId: userId,
        ownerUserId: userId,
      },
    });

    // Create audit event
    await this.createAuditEvent(
      userId,
      'connections:create',
      'data_connection',
      connection.id,
      { dbType: connection.dbType },
    );

    this.logger.log(`Connection ${connection.id} created by user ${userId}`);

    return this.mapConnection(connection);
  }

  /**
   * Connections with the access of a person, as that person may see them:
   * `connectionFor`, and which of them sign in to Knecta's own storage.
   */
  async asSeenBy<T extends ImportCandidate & { access: ItemAccess }>(person: PersonActor, connections: T[]) {
    // With `use` the settings are left out anyway
    const owned = isAdministrator(person) ? [] : connections.filter((c) => c.access?.level === 'owner');
    const ownStorage = await this.madeByImports(owned);
    return connections.map((connection) => connectionFor(connection, ownStorage.has(connection.id)));
  }

  private async madeByImports(connections: ImportCandidate[], client: Pick<PrismaService, 'dataImport'> = this.prisma): Promise<Set<string>> {
    if (connections.length === 0) return new Set();
    return importConnections(client, connections, this.config.get<string>('storage.s3.accessKeyId'));
  }

  /**
   * Update a connection. Its settings (all but name and description) are
   * changed by whoever `mayChangeConnectionSettings` lets, else 403 and nothing
   * is written. The stored settings are read and compared under a lock on the
   * row, so that two requests, on one API server or two, follow each other:
   * what is checked is what the update is laid over. The switch is read in the
   * same transaction, and one that cannot be read ends it.
   */
  async update(id: string, dto: UpdateConnectionDto, person: ConnectionPerson) {
    const userId = person.id;
    const connection = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM data_connections WHERE id = ${id}::uuid FOR UPDATE`;
      const existing = await tx.dataConnection.findUnique({ where: { id } });
      if (!existing) {
        throw itemNotFound('connection', id);
      }

      const changed = changedSettings(existing, dto);
      if (changed.size > 0 && !isAdministrator(person)) {
        const madeByImport = (await this.madeByImports([existing], tx)).has(id);
        if (!(await mayChangeConnectionSettings(person, { madeByImport }, this.settings, tx))) throw connectionSettingsRestricted();
        assertCredentialStays(person, existing, dto, changed);
      }
      return tx.dataConnection.update({ where: { id }, data: this.updateData(dto, changed) });
    });

    this.catalogCache?.evict(id);
    // Pooled sessions hold the old parameters and credential: close them.
    await this.warehousePool?.evict(id);

    // Create audit event
    await this.createAuditEvent(
      userId,
      'connections:update',
      'data_connection',
      connection.id,
      {},
    );

    this.logger.log(`Connection ${id} updated by user ${userId}`);

    return this.mapConnection(connection);
  }

  private updateData(dto: UpdateConnectionDto, changed: ReadonlySet<ConnectionSetting>): any {
    const settings = {
      dbType: dto.dbType,
      host: dto.host,
      port: dto.port,
      databaseName: blankToNull(dto.databaseName),
      username: blankToNull(dto.username),
      useSsl: dto.useSsl,
      options: dto.options,
    };
    return {
      name: dto.name,
      description: blankToNull(dto.description),
      ...Object.fromEntries(Object.entries(settings).filter(([key]) => changed.has(key as ConnectionSetting))),
      // Absent keeps the stored password, an empty one clears it
      ...(dto.password === undefined ? {} : { encryptedCredential: dto.password === '' ? null : encrypt(dto.password, this.encryptionKey) }),
    };
  }

  /**
   * 409 `CONNECTION_IN_USE` while a semantic model, or a live run without one,
   * uses the connection. `ignoreModelIds`: models the caller deletes first.
   */
  async assertNotInUse(id: string, ignoreModelIds: string[] = []): Promise<void> {
    await assertConnectionNotInUse(this.prisma, id, ignoreModelIds);
  }

  /**
   * Delete a connection that nothing uses (else 409 `CONNECTION_IN_USE`, whose
   * details name only the models `reader` has access to). Without `reader`: the
   * uninstall of a benchmark suite or of the sample data, an administrator's.
   */
  async delete(id: string, userId: string, reader?: PersonActor) {
    // Find connection
    const connection = await this.prisma.dataConnection.findUnique({
      where: { id },
    });

    if (!connection) {
      throw itemNotFound('connection', id);
    }

    await removeConnection(this.prisma, id, reader && { person: reader, access: this.access });
    this.catalogCache?.evict(id);
    await this.warehousePool?.evict(id);

    // Create audit event
    await this.createAuditEvent(
      userId,
      'connections:delete',
      'data_connection',
      id,
      {},
    );

    this.logger.log(`Connection ${id} deleted by user ${userId}`);
  }

  /**
   * Test an existing connection with its stored settings; the caller gives
   * none. The message of a failure can name the host, account or bucket, so
   * who does not see those gets it without them.
   */
  async testExisting(id: string, person: PersonActor) {
    const userId = person.id;
    // Find connection
    const connection = await this.prisma.dataConnection.findUnique({
      where: { id },
    });

    if (!connection) {
      throw itemNotFound('connection', id);
    }

    // Decrypt password if stored
    let password: string | undefined = undefined;
    if (connection.encryptedCredential) {
      password = decrypt(connection.encryptedCredential, this.encryptionKey);
    }

    // Build connection parameters
    const params: ConnectionParams = {
      host: connection.host,
      port: connection.port,
      databaseName: connection.databaseName || undefined,
      username: connection.username || undefined,
      password,
      useSsl: connection.useSsl,
      options: connection.options as Record<string, unknown> || undefined,
    };

    // Test connection using appropriate driver
    const driver = getDriver(connection.dbType);
    const result = await driver.testConnection(params);

    // Update test results
    await commitWithinBudget(() =>
      this.prisma.dataConnection.update({
        where: { id },
        data: {
          lastTestedAt: new Date(),
          lastTestResult: result.success,
          lastTestMessage: result.message,
        },
      }),
    );

    // Create audit event
    await this.createAuditEvent(
      userId,
      'connections:test',
      'data_connection',
      connection.id,
      { success: result.success },
    );

    this.logger.log(`Connection ${id} tested by user ${userId}: ${result.success ? 'success' : 'failed'}`);

    if (!result.success && !isAdministrator(person) && (await this.madeByImports([connection])).has(id)) {
      return { ...result, message: 'The storage of this import could not be reached. Ask an administrator to check the connection' };
    }
    return result;
  }

  /**
   * Test new connection parameters without saving
   */
  async testNew(dto: TestConnectionDto) {
    // Build connection parameters
    const params: ConnectionParams = {
      host: dto.host,
      port: dto.port,
      databaseName: dto.databaseName,
      username: dto.username,
      password: dto.password,
      useSsl: dto.useSsl,
      options: dto.options,
    };

    // Test connection using appropriate driver
    const driver = getDriver(dto.dbType);
    const result = await driver.testConnection(params);

    this.logger.log(`New connection test for ${dto.dbType}: ${result.success ? 'success' : 'failed'}`);

    return result;
  }

  /**
   * Map Prisma connection model to API response
   */
  private mapConnection(connection: any) {
    return {
      id: connection.id,
      name: connection.name,
      description: connection.description,
      dbType: connection.dbType,
      host: connection.host,
      port: connection.port,
      databaseName: connection.databaseName,
      username: connection.username,
      hasCredential: connection.encryptedCredential !== null,
      useSsl: connection.useSsl,
      options: connection.options,
      capabilities: { discovery: supportsDiscovery(connection.dbType) },
      lastTestedAt: connection.lastTestedAt,
      lastTestResult: connection.lastTestResult,
      lastTestMessage: connection.lastTestMessage,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
      createdByUserId: connection.createdByUserId,
    };
  }

  /**
   * Create audit event
   */
  private async createAuditEvent(
    actorUserId: string,
    action: string,
    targetType: string,
    targetId: string,
    meta: Record<string, unknown>,
  ) {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId,
        action,
        targetType,
        targetId,
        meta: meta as any,
      },
    });
  }
}
