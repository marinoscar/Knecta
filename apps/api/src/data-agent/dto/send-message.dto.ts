import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AGENT_MODES } from '../agent/research/types';

export const sendMessageSchema = z.object({
  content: z.string().min(1).max(10000),
  /**
   * DA4.15 (#348): `deep_research` runs the research graph for this question;
   * `standard` (the default) runs today's pipeline.
   */
  mode: z.enum(AGENT_MODES).default('standard'),
  /** The model of this question (#1393), of `GET /llm/models`; absent: the last model of the chat, your default, then the platform's. */
  modelId: z.string().uuid().optional(),
});

export class SendMessageDto extends createZodDto(sendMessageSchema) {}
