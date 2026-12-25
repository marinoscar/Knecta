import { z } from 'zod';
import { component, dateTime } from '../openapi/response-schema';

export const LivenessSchema = component('Liveness', z.object({ status: z.string(), timestamp: dateTime() }));

const Dependencies = z.record(z.object({ status: z.enum(['up', 'down']) }).passthrough());

export const HealthReportSchema = component(
  'HealthReport',
  z.object({
    status: z.enum(['ok', 'error', 'shutting_down']),
    info: Dependencies.optional().describe('The dependencies that answer, by name.'),
    error: Dependencies.optional().describe('The dependencies that do not; empty in a 200.'),
    details: Dependencies.describe('Every dependency, by name.'),
    timestamp: dateTime(),
  }),
);
