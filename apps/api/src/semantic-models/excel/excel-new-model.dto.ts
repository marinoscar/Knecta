/** The bodies of a new semantic model from a workbook (XL.6, #1263). */
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { newModelNameSchema } from '../dto/create-run.dto';
import { newModelSourceMapSchema, newModelSourceTargetSchema, refineConnections } from '../dto/import-model.dto';

/** A part of a multipart body that is JSON text; an empty one is left out. */
const jsonText = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    if (value.trim() === '') return undefined;
    try {
      return JSON.parse(value);
    } catch {
      // Refused by the schema: a text is no object
      return value;
    }
  }, schema);

/** The fields of `POST /api/semantic-models/excel/check`, besides `file`. */
export const excelNewCheckSchema = z
  .object({
    name: newModelNameSchema,
    sourceMap: jsonText(newModelSourceMapSchema.optional()),
    defaultSource: jsonText(newModelSourceTargetSchema.optional()),
    checkJobId: z.string().uuid().optional(),
  })
  .superRefine(refineConnections);

/** `POST /api/semantic-models/excel/import`. */
export const excelNewImportSchema = z
  .object({
    checkJobId: z.string().uuid(),
    name: newModelNameSchema.optional(),
    sourceMap: newModelSourceMapSchema.optional(),
    defaultSource: newModelSourceTargetSchema.optional(),
  })
  .superRefine(refineConnections);

export class ExcelNewImportDto extends createZodDto(excelNewImportSchema) {}
