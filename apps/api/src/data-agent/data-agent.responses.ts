import { z } from 'zod';
import { component, dateTime, openObject, pageOf } from '../openapi/response-schema';
import { OwnFeedbackSchema } from './feedback/feedback.responses';
import { StarterQuestionSchema } from '../ontologies/ontologies.responses';

export const DataAgentFeaturesSchema = component(
  'DataAgentFeatures',
  z.object({
    webSearch: z.object({
      enabled: z.boolean(),
    }),
    suggestions: z.object({
      enabled: z.boolean(),
    }),
    diagnostics: z.object({
      enabled: z.boolean(),
    }).describe('Whether the diagnostics downloads are on (`dataAgent.diagnostics.enabled`).'),
    feedback: z.object({
      enabled: z.boolean(),
    }).describe('Whether an answer can be rated (`dataAgent.feedback.enabled`).'),
    usage: z.object({
      enabled: z.boolean(),
    }).describe('Whether question usage is shown: `dataAgent.usage.enabled` and `dataAgent.diagnostics.enabled` are both on.'),
    publicLinks: z.object({
      enabled: z.boolean(),
    }).describe('Whether you can make a public link to your chats now: your role allows it and `access.publicChatLinks.enabled` is on.'),
  }),
);

export const StarterQuestionsSchema = component(
  'StarterQuestions',
  z.object({
    ontologyId: z.string(),
    questions: z.array(StarterQuestionSchema),
  }),
);

export const DataAgentPreferenceSchema = component(
  'DataAgentPreference',
  z.object({
    id: z.string(),
    value: z.string(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    userId: z.string(),
    key: z.string(),
    ontologyId: z.string().nullable(),
    source: z.string(),
  }),
);

export const SharedChatSchema = component(
  'SharedChat',
  z.object({
    chatName: z.string(),
    ontologyName: z.string(),
    sharedAt: z.string(),
    messages: z.array(z.object({
      role: z.string(),
      content: z.string(),
      status: z.string(),
      createdAt: dateTime(),
      metadata: openObject('What the agent recorded with the message: tier, evidence, caveats, charts and usage. Its keys depend on the mode, the outcome and the version that wrote it.').nullable(),
      traces: z.array(z.object({
        provider: z.string(),
        model: z.string(),
        promptTokens: z.number(),
        completionTokens: z.number(),
        totalTokens: z.number(),
        phase: z.string(),
        callIndex: z.number(),
        stepId: z.number().nullable(),
        purpose: z.string(),
        durationMs: z.number(),
        timeToFirstTokenMs: z.number().nullable(),
      })),
    })),
  }),
);

export const DataAgentChatSchema = component(
  'DataAgentChat',
  z.object({
    id: z.string(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    name: z.string(),
    llmProvider: z.string().nullable().describe('Deprecated: the provider of a chat from before models could be chosen.'),
    ontologyId: z.string(),
    webSearchEnabled: z.boolean().nullable(),
    ownerId: z.string(),
    benchmarkId: z.string().nullable(),
  }),
);

export const LastAnswerSchema = component(
  'LastAnswer',
  z.object({
    status: z.enum(['failed', 'running', 'clarification', 'cannot_answer', 'answered', 'stopped']).describe('`stopped`: the owner stopped the answer.'),
    mode: z.enum(['deep_research', 'standard']),
    verified: z.boolean().describe('True only when the metadata records that a verified query was used (`verifiedQueryUsed`).'),
    caveatCount: z.number().describe('Number of caveats recorded in the metadata (`caveats`).'),
  }),
);

export const OntologyAccessSchema = z.enum(['ok', 'none', 'off']);
export type OntologyAccess = z.infer<typeof OntologyAccessSchema>;

export const DataAgentChatListItemSchema = component(
  'DataAgentChatListItem',
  z.object({
    lastAnswer: LastAnswerSchema.nullable(),
    ontologyAccess: OntologyAccessSchema.describe('Whether you can ask in this chat, as in the chat itself.'),
    ontology: z.object({
      status: z.enum(['ready', 'failed', 'creating', 'deleting']),
      name: z.string(),
      dataAgentEnabled: z.boolean(),
    }),
    id: z.string(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    name: z.string(),
    llmProvider: z.string().nullable().describe('Deprecated: the provider of a chat from before models could be chosen.'),
    ontologyId: z.string(),
    webSearchEnabled: z.boolean().nullable(),
    ownerId: z.string(),
    benchmarkId: z.string().nullable(),
  }),
);

export const DataAgentChatPageSchema = component(
  'DataAgentChatPage',
  z.object({
    ...pageOf(DataAgentChatListItemSchema),
  }),
);

export const DataAgentMessageSchema = component(
  'DataAgentMessage',
  z.object({
    id: z.string(),
    status: z.string(),
    createdAt: dateTime(),
    role: z.string(),
    chatId: z.string(),
    content: z.string(),
    metadata: openObject('What the agent recorded with the message: tier, evidence, caveats, charts and usage. Its keys depend on the mode, the outcome and the version that wrote it. `answerModel` { id, name, provider } is the model that answered, by the names of then; absent on older answers. `modelNotice` (ModelNotice) says that it took the place of another.').nullable(),
  }),
);

export const ModelNoticeSchema = component(
  'ModelNotice',
  z.object({
    code: z.literal('model_unavailable'),
    from: z.string().describe('Display name of the model that is no longer there for you.'),
    to: z.string().describe('Display name of the one in its place.'),
  }),
);

export const DataAgentChatDetailSchema = component(
  'DataAgentChatDetail',
  z.object({
    id: z.string(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    name: z.string(),
    llmProvider: z.string().nullable().describe('Deprecated: the provider of a chat from before models could be chosen.'),
    ontologyId: z.string(),
    webSearchEnabled: z.boolean().nullable(),
    ownerId: z.string(),
    benchmarkId: z.string().nullable(),
    ontology: z.object({
      name: z.string(),
      status: z.enum(['ready', 'failed', 'creating', 'deleting']),
      dataAgentEnabled: z.boolean(),
    }),
    model: z.object({ id: z.string(), name: z.string() }).nullable().describe('The model your next question runs on when it names none; null when no registered model would.'),
    modelNotice: ModelNoticeSchema.optional().describe('The model it would have run on is no longer there for you: the next one in the order takes its place.'),
    ontologyAccess: OntologyAccessSchema.describe('Whether you can ask in this chat: `ok`; `none`, you no longer have access to its ontology; `off`, the ontology is switched off for the Data Agent. A chat that takes no question stays readable.'),
    messages: z.array(DataAgentMessageSchema.extend({
      feedback: OwnFeedbackSchema.nullable().optional().describe('Your rating of an assistant message, null without one. Absent on user messages and in benchmark chats.'),
    })),
  }),
);

export const SentMessageSchema = component(
  'SentMessage',
  z.object({
    userMessage: DataAgentMessageSchema,
    assistantMessage: DataAgentMessageSchema,
  }),
);

export const ChatShareSchema = component(
  'ChatShare',
  z.object({
    id: z.string(),
    shareToken: z.string(),
    shareUrl: z.string(),
    expiresAt: dateTime().nullable(),
    isActive: z.boolean(),
    viewCount: z.number(),
    createdAt: dateTime(),
  }),
);

export const StopAnswerResultSchema = component(
  'StopAnswerResult',
  z.object({
    status: z.literal('stopping').describe('The request is stored; the message ends with status `cancelled`.'),
  }),
);

export const AnswerNowResultSchema = component(
  'AnswerNowResult',
  z.object({
    messageId: z.string(),
    status: z.literal('stopping'),
  }),
);
