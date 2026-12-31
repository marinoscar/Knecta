/** The requests of the check and the import of a workbook, of a semantic model and of an ontology (XL.5, XL.8). */
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { MAX_FILE_BYTES } from '../common/excel/workbook.types';

export const excelImportSchema = z.object({ checkJobId: z.string().uuid(), acceptOutdated: z.boolean().optional() });
export class ExcelImportDto extends createZodDto(excelImportSchema) {}

/** The multipart body of a check, for the API reference. */
export const WORKBOOK_UPLOAD_SCHEMA = {
  type: 'object' as const,
  required: ['file'],
  properties: {
    file: { type: 'string' as const, format: 'binary', description: 'The workbook (.xlsx, at most 10 MB)' },
    mode: { type: 'string' as const, enum: ['merge', 'replace'], default: 'merge' },
  },
};

/** The parts of a multipart body: at most one file, and the other fields by name. */
export async function readParts(
  req: FastifyRequest,
  noun: 'workbook' | 'file' = 'workbook',
): Promise<{ file?: { bytes: Buffer; name: string }; fields: Record<string, unknown> }> {
  if (!req.isMultipart?.()) throw new BadRequestException(`Send the ${noun} as multipart/form-data, in the field file`);
  let file: { bytes: Buffer; name: string } | undefined;
  const fields: Record<string, unknown> = {};
  try {
    for await (const part of req.parts({ limits: { fileSize: MAX_FILE_BYTES, files: 1 } })) {
      if (part.type === 'file') file = { bytes: await part.toBuffer(), name: part.filename };
      else fields[part.fieldname] = part.value;
    }
  } catch (error) {
    if ((error as { code?: string }).code !== 'FST_REQ_FILE_TOO_LARGE') throw error;
    throw new PayloadTooLargeException(`The ${noun} is larger than 10 MB`);
  }
  return { file, fields };
}

/** An .xlsx file is a zip archive. */
export function assertWorkbook(file: { bytes: Buffer; name: string }): void {
  if (!file.name.toLowerCase().endsWith('.xlsx') || file.bytes.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') {
    throw new BadRequestException('Only an Excel workbook (.xlsx) can be imported');
  }
}

/** The file and the `mode` of a check, in any order of the parts. */
export async function readWorkbookUpload(req: FastifyRequest): Promise<{ file: { bytes: Buffer; name: string }; mode: 'merge' | 'replace' }> {
  const { file, fields } = await readParts(req);
  const mode = fields.mode ?? 'merge';
  if (!file) throw new BadRequestException('No file provided in the request');
  assertWorkbook(file);
  if (mode !== 'merge' && mode !== 'replace') throw new BadRequestException('mode must be merge or replace');
  return { file, mode };
}
