import type { PackConnections } from '../../../ontologies/sources/answer-sources';
import type { DataAgentStateType } from '../state';

/** The dialect line of a prompt while the connections of the model have different engines. */
const DIALECT_OF_CONNECTION = 'the SQL dialect of the connection the query reads (see "Connections")';

/** The database type a prompt names as its dialect. */
export function promptDatabaseType(state: Pick<DataAgentStateType, 'databaseType'> & Partial<Pick<DataAgentStateType, 'sources'>>): string {
  return state.databaseType || (state.sources ? DIALECT_OF_CONNECTION : state.databaseType);
}

/**
 * The "Connections" block (#649): which connection holds each dataset, for a
 * model with several. Empty with one, so those prompts are as before. It only
 * informs: code decides where a statement runs.
 */
export function buildConnectionsSection(pack: PackConnections | null | undefined): string {
  if (!pack) return '';
  const lines = pack.connections.map((c) => `- ${c.label}: ${c.datasets.join(', ')}`);
  if (pack.unknown.length > 0) lines.push(`- Connection not known: ${pack.unknown.join(', ')}`);
  const parts = [
    `## Connections\n\nThe datasets are in different database connections:\n\n${lines.join('\n')}\n\n` +
      '- One SQL statement reads ONE connection, in the SQL dialect of that connection. Never join or combine datasets of two connections in SQL.\n' +
      '- When the question needs datasets of several connections, name every one of them in the datasets you list, in one step: the system reads each connection on its own and joins the results. Never leave one out or answer from the others alone.',
  ];
  if (pack.relationships.length > 0) {
    parts.push(
      `These relationships connect datasets of different connections. They are not SQL joins:\n\n` +
        pack.relationships.map((r) => `- ${r.relationshipName}: ${r.fromDataset} (many) → ${r.toDataset} (one)`).join('\n'),
    );
  }
  if (pack.metrics.length > 0) {
    parts.push(`These metrics read several connections, so no single SQL statement computes them: ${pack.metrics.join(', ')}. Do not write a formula of your own for them.`);
  }
  return parts.join('\n\n');
}
