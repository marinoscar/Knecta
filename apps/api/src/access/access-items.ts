import { NotFoundException } from '@nestjs/common';
import type { AccessGrantLevel } from '@prisma/client';
import { PERMISSIONS, type PermissionName } from '../common/constants/roles.constants';

/** What a person can be given access to (epic #1372, docs/specs/ACCESS-CONTROL.md). */
export type AccessItemType = 'connection' | 'semantic_model' | 'ontology' | 'ai_model';
/** The items with an owner. A model of an LLM provider has none (#1392): administrators manage it. */
export type OwnedItemType = Exclude<AccessItemType, 'ai_model'>;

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
  grantKey: 'connectionId' | 'semanticModelId' | 'ontologyId' | 'llmModelId';
  /** The levels a grant can hold; the database has the same check. */
  grantLevels: readonly AccessGrantLevel[];
  /** Null for a type of item that nobody owns. */
  ownerColumn: 'owner_user_id' | null;
  /** The flag column that lets everyone use an item without a grant (the default model). */
  openToAll?: 'is_default';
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
    grantLevels: ['use'],
    ownerColumn: 'owner_user_id',
    writePermission: PERMISSIONS.CONNECTIONS_WRITE,
    auditTarget: 'data_connection',
  },
  semantic_model: {
    label: 'Semantic model',
    table: 'semantic_models',
    grantColumn: 'semantic_model_id',
    grantKey: 'semanticModelId',
    grantLevels: ['use', 'edit'],
    ownerColumn: 'owner_user_id',
    writePermission: PERMISSIONS.SEMANTIC_MODELS_WRITE,
    auditTarget: 'semantic_model',
  },
  ontology: {
    label: 'Ontology',
    table: 'ontologies',
    grantColumn: 'ontology_id',
    grantKey: 'ontologyId',
    grantLevels: ['use', 'edit'],
    ownerColumn: 'owner_user_id',
    writePermission: PERMISSIONS.ONTOLOGIES_WRITE,
    auditTarget: 'ontology',
  },
  // Whether it and its provider are on is not a matter of access: `ModelAccessService` adds that
  ai_model: {
    label: 'Model',
    table: 'llm_models',
    grantColumn: 'llm_model_id',
    grantKey: 'llmModelId',
    grantLevels: ['use'],
    ownerColumn: null,
    openToAll: 'is_default',
    writePermission: PERMISSIONS.LLM_PROVIDERS_WRITE,
    auditTarget: 'llm_model',
  },
};

/** In the order of `ACCESS_ITEMS`. */
export const ACCESS_ITEM_TYPES = Object.keys(ACCESS_ITEMS) as [AccessItemType, ...AccessItemType[]];

/**
 * The 404 of an unknown id and of an item the person has no access to: one
 * function for both, so that the answers cannot differ.
 */
export const itemNotFound = (type: AccessItemType, id: string): NotFoundException => new NotFoundException(`${ACCESS_ITEMS[type].label} with ID ${id} not found`);
