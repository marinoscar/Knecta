/**
 * Secrets of a provider in a request (#1389). They are never returned, so an
 * edit sends `********` for one that stays, or leaves it out. A stored secret
 * goes only to the address it was given for: with another address it must be
 * given again, else whoever may edit a provider could read it on a server of
 * their own.
 */
import { BadRequestException } from '@nestjs/common';
import { SENSITIVE_FIELDS, type ProviderType } from './types/provider-config.types';

export const SECRET_MASK = '********';

type Config = Record<string, unknown>;

/** The field that says where the secrets are sent; OpenAI and Anthropic have a fixed address. */
const ADDRESS_FIELD: Partial<Record<ProviderType, string>> = {
  azure_openai: 'endpoint',
  snowflake_cortex: 'account',
  databricks: 'host',
  openai_compatible: 'baseUrl',
};

/** A secret that may be missing: `null` or an empty text removes it. */
const OPTIONAL_SECRETS: Partial<Record<ProviderType, readonly string[]>> = { openai_compatible: ['apiKey', 'headers'] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Where the secrets of a config go, so that two addresses can be compared; empty where it is fixed. */
export const providerAddress = (type: ProviderType, config: Config): string => {
  const value = ADDRESS_FIELD[type] ? config[ADDRESS_FIELD[type]!] : '';
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
};

/** The config with each secret of a list of headers, and each other secret, replaced by the mask. */
export function maskSecrets(type: ProviderType, config: Config): Config {
  const masked = { ...config };
  for (const field of SENSITIVE_FIELDS[type] ?? []) {
    if (!(field in masked)) continue;
    const value = masked[field];
    masked[field] = isRecord(value) ? Object.fromEntries(Object.keys(value).map((name) => [name, SECRET_MASK])) : SECRET_MASK;
  }
  return masked;
}

/**
 * The config a request means: masked and left-out secrets are taken from
 * `stored`. Without a stored config (a new provider) a mask is refused. The
 * result holds no mask.
 */
export function withStoredSecrets(type: ProviderType, sent: Config, stored: Config | null): Config {
  const result = { ...sent };
  const moved = stored !== null && providerAddress(type, sent) !== providerAddress(type, stored);
  const optional = OPTIONAL_SECRETS[type] ?? [];

  const keep = (label: string, value: unknown, masked: boolean): unknown => {
    if (value === undefined) {
      if (masked) throw new BadRequestException(`${label}: enter the value. No value is stored for it.`);
      return undefined;
    }
    if (moved) throw new BadRequestException(`${label}: enter the value again. The address changed, and a stored value is not sent to another address.`);
    return value;
  };

  for (const field of SENSITIVE_FIELDS[type] ?? []) {
    const value = sent[field];
    if (optional.includes(field) && (value === null || value === '')) {
      delete result[field];
    } else if (isRecord(value)) {
      const storedValues = isRecord(stored?.[field]) ? (stored[field] as Record<string, unknown>) : {};
      const byName = new Map(Object.entries(storedValues).map(([name, secret]) => [name.toLowerCase(), secret]));
      result[field] = Object.fromEntries(
        Object.entries(value).map(([name, secret]) => [name, secret === SECRET_MASK ? keep(`config.${field}.${name}`, byName.get(name.toLowerCase()), true) : secret]),
      );
    } else if (value === undefined || value === SECRET_MASK) {
      const secret = keep(`config.${field}`, stored?.[field], value === SECRET_MASK);
      if (secret === undefined) delete result[field];
      else result[field] = secret;
    }
  }
  return result;
}

/** Every secret of a config as text, those inside a list of headers included. */
export function secretTexts(type: ProviderType, config: Config): string[] {
  return (SENSITIVE_FIELDS[type] ?? [])
    .flatMap((field) => (isRecord(config[field]) ? Object.values(config[field] as object) : [config[field]]))
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
}
