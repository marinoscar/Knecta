/** The requests of the check of a YAML or JSON semantic model document (OSL.14). */
import { BadRequestException } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { importModelSchema } from '../dto/import-model.dto';

export function assertDocumentFile({ name }: { name: string }): void {
  if (!/\.(ya?ml|json)$/i.test(name)) throw new BadRequestException('Only .yaml, .yml or .json files can be imported');
}

/** A part that is JSON text; an empty one is left out, and what is no JSON is refused by the schema. */
export function parseJsonPart(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value.trim() === '') return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** The fields of `POST /api/semantic-models/:id/document/check`, besides `file`. */
export const documentCheckSchema = z.object({
  mode: z.enum(['merge', 'replace']).default('merge'),
  sourceMap: z.preprocess(parseJsonPart, importModelSchema.shape.sourceMap),
});

/** `POST /api/semantic-models/:id/document/import`. */
export const documentImportSchema = z.object({ checkJobId: z.string().uuid(), acceptOutdated: z.boolean().optional() });
export class DocumentImportDto extends createZodDto(documentImportSchema) {}
