import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { DIAGNOSTIC_BUNDLE_LEVELS } from '../bundle.types';

export const MESSAGE_DIAGNOSTICS_FORMATS = ['json', 'md'] as const;
export type MessageDiagnosticsFormat = (typeof MESSAGE_DIAGNOSTICS_FORMATS)[number];

export const CHAT_DIAGNOSTICS_FORMATS = ['json', 'jsonl', 'md'] as const;
export type ChatDiagnosticsFormat = (typeof CHAT_DIAGNOSTICS_FORMATS)[number];

const level = z.enum(DIAGNOSTIC_BUNDLE_LEVELS).default('shareable');

/** Query of `GET /data-agent/chats/:chatId/messages/:messageId/diagnostics` (DIAG.3, #517). */
export const messageDiagnosticsQuerySchema = z.object({
  format: z.enum(MESSAGE_DIAGNOSTICS_FORMATS).default('json'),
  level,
});

export class MessageDiagnosticsQueryDto extends createZodDto(messageDiagnosticsQuerySchema) {}

/** Query of `GET /data-agent/chats/:chatId/diagnostics` (DIAG.3, #517). */
export const chatDiagnosticsQuerySchema = z.object({
  format: z.enum(CHAT_DIAGNOSTICS_FORMATS).default('json'),
  level,
});

export class ChatDiagnosticsQueryDto extends createZodDto(chatDiagnosticsQuerySchema) {}
