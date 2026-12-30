import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { itemNotFound } from '../access/access-items';
import { AccessService } from '../access/access.service';
import { toRequestUser } from '../auth/interfaces/authenticated-user.interface';
import { OntologiesService } from '../ontologies/ontologies.service';
import { NeoOntologyService } from '../ontologies/neo-ontology.service';
import { isOntologyAvailableForAgent } from '../data-agent/ontology-availability';
import * as yaml from 'js-yaml';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { McpAuthContext } from './mcp-auth.types';
import { McpToolsService } from './mcp-tools.service';
import { KNECTA_EXTENSION_KEY } from '../semantic-models/agent/osi/knecta-extensions';

/** Server instructions; the first 512 characters stand on their own */
export const MCP_SERVER_INSTRUCTIONS =
  'Knecta answers questions about business data. Call list_ontologies to find an ontology, ' +
  'get_ontology and get_dataset_schema to see its datasets and columns (metadata only), ' +
  'list_concepts and get_concept to read its business concepts (read-only), then ' +
  'ask_question to have the Knecta Data Agent answer in plain language with charts and lineage. ' +
  'ask_question creates a chat the user can open in Knecta; a long question may return status ' +
  '"partial" with the chat id.';

/**
 * Removes `sample_data` from field ai_context (and from the Knecta extension,
 * SMQ.4) so no data values leave through MCP. Returns the YAML unchanged if it
 * cannot be parsed.
 */
export function stripSampleData(datasetYaml: string): string {
  try {
    const parsed = yaml.load(datasetYaml) as { fields?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.fields)) return datasetYaml;
    for (const field of parsed.fields) {
      const ctx = field && typeof field === 'object' ? field.ai_context : null;
      if (ctx && typeof ctx === 'object') delete ctx.sample_data;
      if (field && typeof field === 'object') stripExtensionSampleData(field as Record<string, unknown>);
    }
    return yaml.dump(parsed, { lineWidth: 120, noRefs: true, sortKeys: false });
  } catch {
    return datasetYaml;
  }
}

/** Drop `sample_data` from a field's Knecta extension (the graph inlines it, but be safe). */
function stripExtensionSampleData(field: Record<string, unknown>): void {
  if (!Array.isArray(field.custom_extensions)) return;
  field.custom_extensions = field.custom_extensions.map((entry) => {
    if (!entry || typeof entry !== 'object' || typeof (entry as { data?: unknown }).data !== 'string') return entry;
    try {
      const data = JSON.parse((entry as { data: string }).data);
      const knecta = data && typeof data === 'object' ? data[KNECTA_EXTENSION_KEY] : null;
      if (!knecta || typeof knecta !== 'object' || !('sample_data' in knecta)) return entry;
      delete knecta.sample_data;
      return { ...(entry as object), data: JSON.stringify(data) };
    } catch {
      return entry;
    }
  });
}

/**
 * MCP Server Service
 *
 * Creates and configures MCP Server instances with:
 * - Resources for browsing ontologies and dataset schemas (scope ontologies:read)
 * - The MCP.7 tools (McpToolsService)
 */
@Injectable()
export class McpServerService {
  private readonly logger = new Logger(McpServerService.name);

  constructor(
    private readonly ontologiesService: OntologiesService,
    private readonly neoOntologyService: NeoOntologyService,
    private readonly toolsService: McpToolsService,
    private readonly access: AccessService,
  ) {}

  /**
   * Create an MCP server bound to one caller. Auth (user, client, effective
   * permissions) is captured in closures for every handler.
   */
  createServer(auth: McpAuthContext): McpServer {
    const userPermissions = auth.permissions;
    // The guard reads the user and their roles for each request, and a server serves one request
    const person = toRequestUser(auth.user);
    const server = new McpServer(
      { name: 'Knecta Data Agent', version: '1.0.0' },
      {
        capabilities: { resources: {}, tools: {} },
        instructions: MCP_SERVER_INSTRUCTIONS,
      },
    );

    // ─── Resource: List Ontologies ───
    server.resource(
      'ontologies',
      'knecta://ontologies',
      async () => {
        this.checkPermission(userPermissions, PERMISSIONS.ONTOLOGIES_READ);

        const result = await this.ontologiesService.list({
          page: 1,
          pageSize: 100,
          sortBy: 'name',
          sortOrder: 'asc',
          // Switched off for the Data Agent: never offered over MCP (BM.2)
          dataAgentEnabled: true,
        } as any, this.access.where(person, 'ontology'));

        // Filter to ready status only
        const readyOntologies = result.items.filter(
          (o: any) => o.status === 'ready',
        );

        return {
          contents: [
            {
              uri: 'knecta://ontologies',
              mimeType: 'application/json',
              text: JSON.stringify(
                readyOntologies.map((o: any) => ({
                  id: o.id,
                  name: o.name,
                  description: o.description || '',
                  datasetCount: o.nodeCount || 0,
                  fieldCount: o.relationshipCount || 0,
                })),
              ),
            },
          ],
        };
      },
    );

    // ─── Resource Template: Ontology Details ───
    server.resource(
      'ontology-details',
      new ResourceTemplate('knecta://ontologies/{id}', { list: undefined }),
      async (uri: URL) => {
        this.checkPermission(userPermissions, PERMISSIONS.ONTOLOGIES_READ);

        // Extract ID from URI
        const match = uri.href.match(/knecta:\/\/ontologies\/([^/]+)$/);
        if (!match) {
          throw new Error('Invalid ontology URI');
        }
        const ontologyId = match[1];

        // Get ontology metadata: 404 as for an unknown id without access to it
        await this.access.assert(person, 'ontology', ontologyId, 'use');
        const ontology = await this.ontologiesService.getById(ontologyId);
        // A switched-off ontology reads exactly like an unknown one (BM.2)
        if (!isOntologyAvailableForAgent(ontology)) {
          throw itemNotFound('ontology', ontologyId);
        }
        if (ontology.status !== 'ready') {
          throw new Error('Ontology is not ready');
        }

        // Get list of datasets from Neo4j
        const datasets = await this.neoOntologyService.listDatasets(
          ontologyId,
        );

        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({
                ontology: {
                  id: ontology.id,
                  name: ontology.name,
                  description: ontology.description || '',
                },
                datasets: datasets.map((d) => ({
                  name: d.name,
                  description: d.description || '',
                  source: d.source || '',
                  // A dataset built from a query (#674) has no table to name; the query is never returned
                  ...(d.sourceKind === 'query' ? { sourceKind: d.sourceKind, sourceTables: d.sourceTables ?? [] } : {}),
                })),
              }),
            },
          ],
        };
      },
    );

    // ─── Resource Template: Dataset Schema ───
    server.resource(
      'dataset-schema',
      new ResourceTemplate('knecta://ontologies/{ontologyId}/datasets/{datasetName}', {
        list: undefined,
      }),
      async (uri: URL) => {
        this.checkPermission(userPermissions, PERMISSIONS.ONTOLOGIES_READ);

        // Extract ontologyId and datasetName from URI
        const match = uri.href.match(
          /knecta:\/\/ontologies\/([^/]+)\/datasets\/(.+)$/,
        );
        if (!match) {
          throw new Error('Invalid dataset URI');
        }
        const [, ontologyId, datasetName] = match;

        // An ontology that is unknown, switched off (BM.2) or not shared with the person has no datasets to show
        const ontology = await this.access
          .assert(person, 'ontology', ontologyId, 'use')
          .then(() => this.ontologiesService.getById(ontologyId))
          .catch((error: unknown) => {
            if (error instanceof NotFoundException) return null;
            throw error;
          });
        if (!ontology || !isOntologyAvailableForAgent(ontology)) {
          throw new Error(`Dataset ${datasetName} not found`);
        }

        // Get dataset YAML from Neo4j
        const datasets = await this.neoOntologyService.getDatasetsByNames(
          ontologyId,
          [datasetName],
        );

        if (datasets.length === 0) {
          throw new Error(`Dataset ${datasetName} not found`);
        }

        return {
          contents: [
            {
              uri,
              mimeType: 'text/yaml',
              text: stripSampleData(datasets[0].yaml),
            },
          ],
        };
      },
    );

    // ─── Tools (MCP.7) ───
    this.toolsService.register(server, auth);

    return server;
  }

  /**
   * Check if user has a required permission
   */
  private checkPermission(userPermissions: string[], required: string): void {
    if (!userPermissions.includes(required)) {
      throw new Error(`insufficient_scope: needs ${required}`);
    }
  }
}
