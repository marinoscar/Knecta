import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { redirectUriPolicyError } from './redirect-uri.util';

export const PRECONFIGURED_CLIENTS_ENV = 'OAUTH_PRECONFIGURED_CLIENTS';

const entrySchema = z.object({
  clientId: z
    .string()
    .min(3)
    .max(200)
    .regex(/^[A-Za-z0-9._~-]+$/, 'clientId may use letters, digits and . _ ~ -'),
  name: z.string().trim().min(1).max(200),
  redirectUris: z.array(z.string().min(1).max(2048)).min(1).max(20),
  type: z.enum(['public', 'confidential']).default('public'),
});

export type PreconfiguredClient = z.infer<typeof entrySchema>;

/**
 * Parse OAUTH_PRECONFIGURED_CLIENTS (a JSON array of
 * `{ clientId, name, redirectUris, type }`). Public clients only: a
 * confidential client would need its secret in the environment, so it is
 * refused with a warning. Invalid entries are skipped with a warning.
 */
export function parsePreconfiguredClients(
  raw: string | undefined,
  warn: (message: string) => void = () => undefined,
): PreconfiguredClient[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warn(`${PRECONFIGURED_CLIENTS_ENV} is not valid JSON; ignored`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    warn(`${PRECONFIGURED_CLIENTS_ENV} must be a JSON array; ignored`);
    return [];
  }
  const out: PreconfiguredClient[] = [];
  const seen = new Set<string>();
  parsed.forEach((item, index) => {
    const result = entrySchema.safeParse(item);
    if (!result.success) {
      warn(`${PRECONFIGURED_CLIENTS_ENV}[${index}] is invalid (${result.error.issues[0]?.message}); skipped`);
      return;
    }
    const entry = result.data;
    if (entry.type === 'confidential') {
      warn(
        `${PRECONFIGURED_CLIENTS_ENV}[${index}] (${entry.clientId}) is confidential; only public clients can be ` +
          'configured from the environment (create confidential clients in Administration). Skipped',
      );
      return;
    }
    const problem = entry.redirectUris.map((u) => redirectUriPolicyError(u)).find(Boolean);
    if (problem) {
      warn(`${PRECONFIGURED_CLIENTS_ENV}[${index}] (${entry.clientId}): ${problem}; skipped`);
      return;
    }
    if (seen.has(entry.clientId)) {
      warn(`${PRECONFIGURED_CLIENTS_ENV}[${index}] repeats ${entry.clientId}; skipped`);
      return;
    }
    seen.add(entry.clientId);
    out.push(entry);
  });
  return out;
}

/**
 * Upserts the pre-registered public clients from OAUTH_PRECONFIGURED_CLIENTS
 * at startup with source `admin` (#94). Name and return addresses follow the
 * environment; an admin's disable is kept. Never fails startup.
 */
@Injectable()
export class OAuthPreconfiguredClientsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OAuthPreconfiguredClientsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.sync();
  }

  async sync(raw: string | undefined = this.config.get<string>(PRECONFIGURED_CLIENTS_ENV)): Promise<number> {
    const entries = parsePreconfiguredClients(raw, (m) => this.logger.warn(m));
    let applied = 0;
    for (const entry of entries) {
      try {
        const existing = await this.prisma.oAuthClient.findUnique({ where: { clientId: entry.clientId } });
        if (existing && (existing.source !== 'admin' || existing.type !== 'public')) {
          this.logger.warn(
            `${PRECONFIGURED_CLIENTS_ENV}: ${entry.clientId} already exists as a ${existing.source} ${existing.type} client; skipped`,
          );
          continue;
        }
        await this.prisma.oAuthClient.upsert({
          where: { clientId: entry.clientId },
          create: {
            clientId: entry.clientId,
            name: entry.name,
            redirectUris: entry.redirectUris,
            type: 'public',
            secretHash: null,
            source: 'admin',
            metadata: { preconfigured: true },
          },
          update: { name: entry.name, redirectUris: entry.redirectUris },
        });
        applied++;
      } catch (error) {
        this.logger.warn(
          `${PRECONFIGURED_CLIENTS_ENV}: could not save ${entry.clientId}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
    if (applied > 0) this.logger.log(`Pre-registered ${applied} OAuth client(s) from the environment`);
    return applied;
  }
}
