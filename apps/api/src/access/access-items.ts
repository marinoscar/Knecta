import { NotFoundException } from '@nestjs/common';
import { PERMISSIONS, type PermissionName } from '../common/constants/roles.constants';

/** What a person can be given access to (epic #1372, docs/specs/ACCESS-CONTROL.md). */
export type AccessItemType = 'connection' | 'semantic_model' | 'ontology';

/** From the lowest to the highest. A grant holds `use` or `edit`; `owner` is the owner of the item or an administrator. */
export const ACCESS_LEVELS = ['use', 'edit', 'owner'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const reaches = (level: AccessLevel, required: AccessLevel): boolean => ACCESS_LEVELS.indexOf(level) >= ACCESS_LEVELS.indexOf(required);

interface AccessItem {
  /** Starts the text of a 404. */
  label: string;
  /** Table and column names: constants, the only text that is put into SQL. */
  table: string;
  grantColumn: string;
  /** The same column on the Prisma model `AccessGrant`. */
  grantKey: 'connectionId' | 'semanticModelId' | 'ontologyId';
  /** Null for a type of item that nobody owns. */
  ownerColumn: 'owner_user_id' | null;
  /** What a role needs to change the access of an item, and to own one. */
  writePermission: PermissionName;
  auditTarget: string;
}

export const ACCESS_ITEMS: Readonly<Record<AccessItemType, AccessItem>> = {
  connection: {
    label: 'Connection',
    table: 'data_connections',
    grantColumn: 'connection_id',
    grantKey: 'connectionId',
    ownerColumn: 'owner_user_id',
    writePermission: PERMISSIONS.CONNECTIONS_WRITE,
    auditTarget: 'data_connection',
  },
  semantic_model: {
    label: 'Semantic model',
    table: 'semantic_models',
    grantColumn: 'semantic_model_id',
    grantKey: 'semanticModelId',
    ownerColumn: 'owner_user_id',
    writePermission: PERMISSIONS.SEMANTIC_MODELS_WRITE,
    auditTarget: 'semantic_model',
  },
  ontology: {
    label: 'Ontology',
    table: 'ontologies',
    grantColumn: 'ontology_id',
    grantKey: 'ontologyId',
    ownerColumn: 'owner_user_id',
    writePermission: PERMISSIONS.ONTOLOGIES_WRITE,
    auditTarget: 'ontology',
  },
};

/** In the order of `ACCESS_ITEMS`. */
export const ACCESS_ITEM_TYPES = Object.keys(ACCESS_ITEMS) as [AccessItemType, ...AccessItemType[]];

/**
 * The 404 of an unknown id and of an item the person has no access to: one
 * function for both, so that the answers cannot differ.
 */
export const itemNotFound = (type: AccessItemType, id: string): NotFoundException => new NotFoundException(`${ACCESS_ITEMS[type].label} with ID ${id} not found`);
