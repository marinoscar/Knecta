import * as mysql from 'mysql2/promise';
import { onBudgetEnd } from '../../common/request-budget';
import { DatabaseDriver, ConnectionParams, ConnectionTestResult } from './driver.interface';

/**
 * Connection test only: no schema discovery and no agent SQL. The protocol has
 * no cancel (`KILL QUERY` needs a second login), so the statement carries its
 * own limit, after which the server stops it. When the budget of the request
 * ends, the connection is closed without waiting for the answer.
 */
export class MySQLDriver implements DatabaseDriver {
  async testConnection(params: ConnectionParams): Promise<ConnectionTestResult> {
    const start = Date.now();
    let connection: mysql.Connection | null = null;
    let keep: (() => void) | undefined;

    try {
      const opened = await mysql.createConnection({
        host: params.host,
        port: params.port,
        database: params.databaseName || undefined,
        user: params.username || undefined,
        password: params.password || undefined,
        ssl: params.useSsl ? { rejectUnauthorized: false } : undefined,
        connectTimeout: 10000,
      });

      connection = opened;
      keep = onBudgetEnd(() => opened.destroy());
      // In ms; MariaDB reads the hint as a comment
      await opened.query('SELECT /*+ MAX_EXECUTION_TIME(10000) */ 1');
      const latencyMs = Date.now() - start;
      return { success: true, message: 'Connection successful', latencyMs };
    } catch (error) {
      const latencyMs = Date.now() - start;
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, message, latencyMs };
    } finally {
      keep?.();
      if (connection) {
        try {
          await connection.end();
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  }
}
