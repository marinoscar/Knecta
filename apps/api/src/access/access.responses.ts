import { z } from 'zod';
import { component, dateTime, pageOf } from '../openapi/response-schema';
import { ACCESS_ITEM_TYPES } from './access-items';

const PersonSchema = component('AccessPerson', z.object({ id: z.string(), displayName: z.string().nullable() }));
const LevelSchema = z.enum(['use', 'edit', 'owner']);

/** `access` in the lists and details of connections, semantic models and ontologies. */
export const ItemAccessSchema = component(
  'ItemAccess',
  z
    .object({
      level: LevelSchema.describe('What you may do with the item. `owner` for its owner and for administrators.'),
      owner: PersonSchema.nullable().describe('Null when the owner was deleted: administrators manage the item.'),
      shared: z.enum(['private', 'some', 'everyone']).optional().describe('With whom it is shared. Only with level `owner`.'),
    })
    .describe('Your access to the item.'),
);

/** `access` of `GET /semantic-models/:id`: also what the person may do with the connections of the model. */
export const SemanticModelAccessSchema = component(
  'SemanticModelAccess',
  ItemAccessSchema.extend({
    canReadWarehouse: z.boolean().describe('Whether you may use every connection the model reads. Without it, what reads the data or changes more than texts is refused with CONNECTION_ACCESS_REQUIRED.'),
    missingSources: z
      .array(
        z.object({
          sourceKey: z.string(),
          connectionName: z.string(),
          ownerName: z.string().nullable().describe('The display name of the owner of the connection, never an email. Null without an owner or a name.'),
        }),
      )
      .optional()
      .describe('The sources whose connection you may not use. Only with level `edit` or `owner`.'),
  }),
);

/** The semantic model of an ontology, for a person who may not use it. */
export const HiddenSemanticModelSchema = component(
  'HiddenSemanticModel',
  z.object({ hidden: z.literal(true) }).describe('There is a semantic model and you have no access to it: its id and name are left out.'),
);

const grantSubject = () =>
  z.object({
    kind: z.enum(['user', 'group']),
    id: z.string(),
    name: z.string().describe('The email for a person without a name.'),
    detail: z.union([z.string(), z.number()]).describe('The email of a person; the number of members of a group.'),
  });

export const AccessGrantSchema = component(
  'AccessGrant',
  z.object({
    id: z.string(),
    subject: grantSubject(),
    level: z.enum(['use', 'edit']),
    grantedBy: PersonSchema.nullable().describe('Who shared it first; null when that person was deleted.'),
    createdAt: dateTime(),
  }),
);

export const ItemSharingSchema = component(
  'ItemSharing',
  z.object({
    owner: PersonSchema.nullable().describe('Null when the owner was deleted, and always for an LLM model: administrators manage the item.'),
    myLevel: LevelSchema,
    canShare: z.boolean().describe('Whether you may change the access: level `owner`, with the write permission of the item.'),
    isDefault: z
      .boolean()
      .optional()
      .describe('Only for an LLM model. True: it is the default model, which everyone may use, so its grants change nothing until another model is the default.'),
    everyone: z.enum(['use', 'edit']).nullable().optional().describe('What everyone who can sign in may do; null for nothing. Only with level `owner`.'),
    everyoneGrantId: z.string().nullable().optional().describe('The id to take the access of everyone away with; null when there is none. Only with level `owner`.'),
    grants: z.array(AccessGrantSchema).optional().describe('The people and groups it is shared with, oldest first. Only with level `owner`.'),
  }),
);

const AccessReviewItemSchema = component(
  'AccessReviewItem',
  z.object({
    type: z.enum(ACCESS_ITEM_TYPES),
    id: z.string(),
    name: z.string(),
    owner: z
      .object({ id: z.string(), displayName: z.string().describe('The email for a person without a name.') })
      .nullable()
      .describe('Null for an item without an owner, and always for an LLM model: administrators manage it.'),
    everyone: z.enum(['use', 'edit']).nullable().describe('What everyone who can sign in may do; null for nothing. `use` for the default LLM model, also without a grant.'),
    grants: z
      .array(z.object({ id: z.string(), subject: grantSubject(), level: z.enum(['use', 'edit']) }))
      .describe('The first 5 people and groups it is shared with, oldest first; `grantCount` counts all.'),
    grantCount: z.number().describe('People and groups it is shared with. "Everyone" is not counted.'),
    peopleCount: z
      .number()
      .describe('Active people who reach the item as owner, by name, through a group or through everyone, each once. Administrators are left out: they reach everything.'),
  }),
);

export const AccessReviewPageSchema = component('AccessReviewPage', z.object({ ...pageOf(AccessReviewItemSchema) }));
