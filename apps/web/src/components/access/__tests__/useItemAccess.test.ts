import { describe, expect, it } from 'vitest';

import type { AccessLevel, SharedItemType } from '../../../types';
import { rightsOf } from '../useItemAccess';

const ME = 'maria';
const all = () => true;
const item = (level: AccessLevel, ownerId = 'javier') => ({ access: { level, owner: { id: ownerId, displayName: 'Javier Castillo' } } });
const summary = (type: SharedItemType, level: AccessLevel, hasPermission: (p: string) => boolean = all) => {
  const { canEdit, canDelete, canGenerate, canTest, canShare } = rightsOf(type, item(level), hasPermission, ME);
  return Object.entries({ canEdit, canDelete, canGenerate, canTest, canShare })
    .filter(([, yes]) => yes)
    .map(([name]) => name);
};

describe('rightsOf', () => {
  it.each([
    ['connection', 'use', []],
    ['connection', 'owner', ['canEdit', 'canDelete', 'canTest', 'canShare']],
    ['semantic_model', 'use', []],
    ['semantic_model', 'edit', ['canEdit', 'canGenerate']],
    ['semantic_model', 'owner', ['canEdit', 'canDelete', 'canGenerate', 'canShare']],
    ['ontology', 'use', []],
    ['ontology', 'edit', ['canEdit']],
    ['ontology', 'owner', ['canEdit', 'canDelete', 'canShare']],
  ] as const)('%s with level %s', (type, level, expected) => {
    expect(summary(type, level)).toEqual(expected);
  });

  it('the role counts too: level "edit" or "owner" without the write permission changes and shares nothing', () => {
    const viewer = (p: string) => p.endsWith(':read');
    expect(summary('semantic_model', 'edit', viewer)).toEqual([]);
    expect(summary('ontology', 'owner', viewer)).toEqual([]);
    expect(rightsOf('ontology', item('edit'), viewer, ME).can('ontologies:read')).toBe(true);
  });

  it('a permission of another area is the role alone', () => {
    const rights = rightsOf('ontology', item('use'), all, ME);
    expect(rights.can('data_agent:diagnostics')).toBe(true);
    expect(rights.can('ontologies:write')).toBe(false);
  });

  it('allows nothing while there is no item', () => {
    const rights = rightsOf('ontology', null, all, ME);
    expect(rights).toMatchObject({ level: null, canEdit: false, canDelete: false, canShare: false, mine: false });
    expect(rights.can('ontologies:read')).toBe(false);
  });

  it('an answer without `access` leaves the decision to the API, but offers no sharing', () => {
    expect(rightsOf('ontology', {}, all, ME)).toMatchObject({ level: null, canEdit: true, canShare: false });
  });

  it('knows whose the item is', () => {
    expect(rightsOf('ontology', item('owner', ME), all, ME).mine).toBe(true);
    expect(rightsOf('ontology', item('owner'), all, ME).mine).toBe(false);
    expect(rightsOf('ontology', { access: { level: 'owner', owner: null } }, all, undefined).mine).toBe(false);
  });
});
