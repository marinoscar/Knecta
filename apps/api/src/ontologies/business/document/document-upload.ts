/** The multipart body of the check of a YAML or JSON ontology document (OSL.8). */
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { MAX_FILE_BYTES } from '../../../common/excel/workbook.types';
import type { OntologyDocumentFiles } from './ontology-document-import.service';

const TOO_LARGE = 'The files are larger than 10 MB';

export const DOCUMENT_UPLOAD_SCHEMA = {
  type: 'object' as const,
  required: ['file'],
  properties: {
    file: { type: 'string' as const, format: 'binary', description: 'The ontology document (.yaml, .yml or .json)' },
    mappingFile: { type: 'string' as const, format: 'binary', description: 'The mapping document; 10 MB with the other file' },
    mode: { type: 'string' as const, enum: ['merge', 'replace'], default: 'merge' },
  },
};

export async function readDocumentUpload(req: FastifyRequest): Promise<{ files: OntologyDocumentFiles; mode: 'merge' | 'replace' }> {
  if (!req.isMultipart?.()) throw new BadRequestException('Send the files as multipart/form-data, in the field file');
  const parts: Record<string, { bytes: Buffer; name: string }> = {};
  let mode: unknown = 'merge';
  try {
    for await (const part of req.parts({ limits: { fileSize: MAX_FILE_BYTES, files: 2 } })) {
      if (part.type !== 'file') {
        if (part.fieldname === 'mode') mode = part.value;
        continue;
      }
      const bytes = await part.toBuffer();
      if (part.fieldname !== 'file' && part.fieldname !== 'mappingFile') {
        throw new BadRequestException('A file goes in the field file or mappingFile');
      }
      if (!/\.(ya?ml|json)$/i.test(part.filename)) throw new BadRequestException('Only .yaml, .yml or .json files can be imported');
      parts[part.fieldname] = { bytes, name: part.filename };
    }
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'FST_FILES_LIMIT') throw new BadRequestException('At most two files: file and mappingFile');
    if (code !== 'FST_REQ_FILE_TOO_LARGE') throw error;
    throw new PayloadTooLargeException(TOO_LARGE);
  }
  if (!parts.file) throw new BadRequestException('No file provided in the request');
  if (parts.file.bytes.length + (parts.mappingFile?.bytes.length ?? 0) > MAX_FILE_BYTES) throw new PayloadTooLargeException(TOO_LARGE);
  if (mode !== 'merge' && mode !== 'replace') throw new BadRequestException('mode must be merge or replace');
  return { files: { ontology: parts.file, mapping: parts.mappingFile }, mode };
}
