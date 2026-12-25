import { requestBudgetSignal, throwIfBudgetEnded } from '../../common/request-budget';
import { DatabaseDriver, ConnectionParams, ConnectionTestResult } from './driver.interface';

/**
 * Connection test only: no schema discovery and no agent SQL. The server gives
 * the handle of a statement before its result, and a statement can be
 * cancelled from then on: when the budget of the request has ended, no
 * statement is sent, and one that was sent is cancelled.
 */
export class DatabricksDriver implements DatabaseDriver {
  async testConnection(params: ConnectionParams): Promise<ConnectionTestResult> {
    const start = Date.now();

    try {
      // Dynamic import to handle cases where the package might not be available
      const { DBSQLClient } = await import('@databricks/sql');

      const httpPath = params.options?.httpPath as string;
      if (!httpPath) {
        return { success: false, message: 'HTTP Path is required for Databricks connections', latencyMs: Date.now() - start };
      }

      const authMethod = (params.options?.authMethod as string) || 'token';
      const client = new DBSQLClient();

      if (authMethod === 'oauth_m2m') {
        const oauthClientId = params.options?.oauthClientId as string | undefined;
        if (!oauthClientId) {
          return {
            success: false,
            message: 'OAuth Client ID is required for OAuth M2M authentication',
            latencyMs: Date.now() - start,
          };
        }
        await client.connect({
          authType: 'databricks-oauth',
          host: params.host,
          path: httpPath,
          oauthClientId,
          oauthClientSecret: params.password || '',
        } as Parameters<typeof client.connect>[0]);
      } else {
        await client.connect({
          host: params.host,
          path: httpPath,
          token: params.password || '',
        });
      }

      try {
        const session = await client.openSession();
        throwIfBudgetEnded();
        const queryOperation = await session.executeStatement('SELECT 1');
        if (requestBudgetSignal()?.aborted) await queryOperation.cancel();
        else await queryOperation.close();
        await session.close();
      } finally {
        // Closes a session that is still open too
        await client.close().catch(() => undefined);
      }

      const latencyMs = Date.now() - start;
      return { success: true, message: 'Connection successful', latencyMs };
    } catch (error) {
      const latencyMs = Date.now() - start;
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, message, latencyMs };
    }
  }
}
