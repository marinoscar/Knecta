import { z } from 'zod';
import { component } from '../../openapi/response-schema';

export const ConnectionQueryHistorySchema = component(
  'ConnectionQueryHistory',
  z.object({
    supported: z.boolean().describe('Knecta can read the query history of this type of connection.'),
    access: z
      .enum(['yes', 'needs_permission', 'not_supported', 'unknown'])
      .describe('Whether the login of the connection may read it. `unknown`: the data source did not answer, or was not asked because an administrator has query history off.'),
    windowDays: z.number().nullable().describe('Days the data source keeps, as far as this login can see; null when not known.'),
    available: z.boolean().describe('The setting `semanticModel.evidence.queryHistory.enabled` of the system.'),
    enabled: z.boolean().describe('The switch of this connection. Nothing is read unless `available` is true too.'),
    days: z.number().describe('Days a run reads.'),
    excludeLogins: z.array(z.string()).nullable().describe('Null for whoever may not change the switch: that takes access level `owner` and `connections:write`.'),
    grantSql: z.string().nullable().describe('With `needs_permission`: what an administrator of the data source runs. Knecta never runs it. Null for whoever may not change the switch.'),
    summary: z
      .object({
        queries: z.number(),
        people: z.number(),
        days: z.number().describe('The days counted: `days`, or fewer when the data source keeps fewer.'),
      })
      .nullable()
      .describe('Counts of what a run would read, at most 15 minutes old. Null unless the history is on and can be read, or when the count failed.'),
  }),
);
