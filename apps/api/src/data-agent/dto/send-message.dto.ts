import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AGENT_MODES } from '../agent/research/types';

export const sendMessageSchema = z.object({
  content: z.string().min(1).max(10000),
  /**
   * DA4.15 (#348): `deep_research` runs the research graph for this question
   * (409 RESEARCH_DISABLED while `dataAgent.research.enabled` is off);
   * `standard` (the default) runs today's pipeline.
   */
  mode: z.enum(AGENT_MODES).default('standard'),
});

export class SendMessageDto extends createZodDto(sendMessageSchema) {}
