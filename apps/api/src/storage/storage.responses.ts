import { z } from 'zod';
import { component } from '../openapi/response-schema';

export const StorageObjectSchema = component(
  'StorageObject',
  z.object({
    id: z.string(),
    name: z.string(),
    size: z.string(),
    mimeType: z.string(),
    status: z.enum(['pending', 'ready', 'failed', 'uploading', 'processing']),
    metadata: z.record(z.unknown()).nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
);

export const StorageObjectPageSchema = component(
  'StorageObjectPage',
  z.object({
    items: z.array(StorageObjectSchema),
    meta: z.object({
      page: z.number(),
      pageSize: z.number(),
      totalItems: z.number(),
      totalPages: z.number(),
    }),
  }),
);

export const DownloadUrlSchema = component(
  'DownloadUrl',
  z.object({
    url: z.string(),
    expiresIn: z.number(),
  }),
);

export const StartedUploadSchema = component(
  'StartedUpload',
  z.object({
    objectId: z.string(),
    uploadId: z.string(),
    partSize: z.number(),
    totalParts: z.number(),
    presignedUrls: z.array(z.object({
      partNumber: z.number(),
      url: z.string(),
    })),
  }),
);

export const UploadStatusSchema = component(
  'UploadStatus',
  z.object({
    objectId: z.string(),
    status: z.enum(['pending', 'ready', 'failed', 'uploading', 'processing']),
    uploadedParts: z.array(z.number()),
    totalParts: z.number(),
    uploadedBytes: z.string(),
    totalBytes: z.string(),
  }),
);
