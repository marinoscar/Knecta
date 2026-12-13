import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const name = z.string().trim().min(1).max(200);
const redirectUris = z.array(z.string().trim().min(1).max(2048)).min(1).max(20);

export const createOAuthClientSchema = z.object({
  name,
  redirectUris,
  type: z.enum(['public', 'confidential']),
});

export const updateOAuthClientSchema = z
  .object({
    name: name.optional(),
    redirectUris: redirectUris.optional(),
    disabled: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Nothing to update',
  });

export const listOAuthClientsQuerySchema = z.object({
  source: z.enum(['admin', 'dynamic', 'metadata_document']).optional(),
  includeDisabled: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
});

export class CreateOAuthClientDto extends createZodDto(createOAuthClientSchema) {}
export class UpdateOAuthClientDto extends createZodDto(updateOAuthClientSchema) {}
export class ListOAuthClientsQueryDto extends createZodDto(listOAuthClientsQuerySchema) {}
