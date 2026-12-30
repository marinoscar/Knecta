import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { ROLES } from '../common/constants/roles.constants';
import type { PrismaService } from '../prisma/prisma.service';
import type { UpdateConnectionDto } from './dto/update-connection.dto';

export const CONNECTION_PASSWORD_REQUIRED = 'CONNECTION_PASSWORD_REQUIRED';
export const CONNECTION_CREATION_RESTRICTED = 'CONNECTION_CREATION_RESTRICTED';

/** Who asks. */
export type PersonActor = Pick<RequestUser, 'id' | 'roles'>;

export const isAdministrator = (person: PersonActor): boolean => person.roles.includes(ROLES.ADMIN);

/**
 * 403: a connection that a data import made signs in to Knecta's own storage,
 * so only an administrator changes its settings (#1443).
 */
export function connectionSettingsRestricted(): ForbiddenException {
  return new ForbiddenException({
    code: CONNECTION_CREATION_RESTRICTED,
    message: 'Only an administrator can change where or how this connection signs in. You can change its name and description',
  });
}

/** What says where, or as whom, Knecta connects: every field but the name and the description. */
export const CONNECTION_SETTINGS = ['dbType', 'host', 'port', 'databaseName', 'username', 'password', 'useSsl', 'options'] as const;
export type ConnectionSetting = (typeof CONNECTION_SETTINGS)[number];

/** Settings that decide where the stored credential goes, or how: `useSsl` may send it in clear, and an option can name a host, an account or a folder. */
const DESTINATION: ReadonlySet<ConnectionSetting> = new Set(['dbType', 'host', 'port', 'useSsl', 'options'] as const);

export interface StoredSettings {
  dbType: string;
  host: string;
  port: number;
  databaseName: string | null;
  username: string | null;
  encryptedCredential: string | null;
  useSsl: boolean;
  options: unknown;
}

/** A value for comparing: a blank text is no value, and an object is the same in any order of its keys. */
function comparable(value: unknown): unknown {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
  if (Array.isArray(value)) return value.map(comparable);
  if (typeof value !== 'object') return value;
  const entries = Object.entries(value)
    .map(([key, v]) => [key, comparable(v)] as const)
    .filter(([, v]) => v !== null)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length > 0 ? entries : null;
}

/**
 * The settings a request would change. One sent with its stored value is no
 * change, so that a form can send all of them. A password always is one: the
 * answer does not say whether it equals the stored one.
 */
export function changedSettings(stored: StoredSettings, dto: UpdateConnectionDto): Set<ConnectionSetting> {
  return new Set(
    CONNECTION_SETTINGS.filter((key) => {
      if (dto[key] === undefined) return false;
      if (key === 'password') return dto.password !== '' || stored.encryptedCredential !== null;
      return JSON.stringify(comparable(dto[key])) !== JSON.stringify(comparable(stored[key]));
    }),
  );
}

/**
 * 400 `CONNECTION_PASSWORD_REQUIRED`: a stored password belongs to the address it
 * was given for. Whoever is no administrator sends it again with another one.
 */
export function assertCredentialStays(person: PersonActor, stored: StoredSettings, dto: UpdateConnectionDto, changed: ReadonlySet<ConnectionSetting>): void {
  if (isAdministrator(person) || stored.encryptedCredential === null || dto.password !== undefined) return;
  if (![...changed].some((key) => DESTINATION.has(key))) return;
  throw new BadRequestException({
    code: CONNECTION_PASSWORD_REQUIRED,
    message: 'Enter the password again to change where or how Knecta connects',
  });
}

/** What tells a connection of a data import. */
export interface ImportCandidate {
  id: string;
  dbType: string;
  username: string | null;
  options: unknown;
}

/**
 * Which of these connections a data import made (#1443): they sign in to
 * Knecta's own storage. Read from PostgreSQL each time:
 * - an import names the connection, or a table of an old import does (imports
 *   had one connection per table);
 * - or, for one that outlived its import: its folder is one of the imports, or
 *   it signs in with the access key of Knecta's own storage.
 */
export async function importConnections(
  prisma: Pick<PrismaService, 'dataImport'>,
  connections: readonly ImportCandidate[],
  storageAccessKey: string | undefined,
): Promise<Set<string>> {
  const found = new Set(
    connections
      .filter(({ dbType, username, options }) => {
        const folder = (options as Record<string, unknown> | null)?.pathPrefix;
        return (dbType === 's3' && typeof folder === 'string' && /^\/*data-imports(?:\/|$)/.test(folder)) || (!!storageAccessKey && username === storageAccessKey);
      })
      .map(({ id }) => id),
  );
  const rest = connections.map(({ id }) => id).filter((id) => !found.has(id));
  if (rest.length === 0) return found;

  const imports = await prisma.dataImport.findMany({
    where: { OR: [{ connectionId: { in: rest } }, ...rest.map((connectionId) => ({ outputTables: { array_contains: [{ connectionId }] } }))] },
    select: { connectionId: true, outputTables: true },
  });
  const named = new Set(imports.flatMap((item) => [item.connectionId, ...((item.outputTables ?? []) as Array<{ connectionId?: string }>).map((table) => table.connectionId)]));
  for (const id of rest) if (named.has(id)) found.add(id);
  return found;
}
