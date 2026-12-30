import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockUser } from '../../../__tests__/utils/test-utils';
import { AuthContext } from '../../../contexts/AuthContext';
import { getOntology, getSemanticModel } from '../../../services/api';
import { useReadAccess } from '../useReadAccess';

vi.mock('../../../services/api', async (importOriginal) => ({ ...(await importOriginal<object>()), getOntology: vi.fn(), getSemanticModel: vi.fn() }));

const wrapper = ({ children }: { children: ReactNode }) => (
  <AuthContext.Provider value={{ user: { ...mockUser, permissions: ['ontologies:write', 'semantic_models:write'] } } as never}>{children}</AuthContext.Provider>
);
const read = (id: string | null, needed = true, type: 'ontology' | 'semantic_model' = 'ontology') =>
  renderHook((props: { id: string | null }) => useReadAccess(type, props.id, needed), { wrapper, initialProps: { id } });

describe('useReadAccess', () => {
  beforeEach(() => vi.resetAllMocks());

  it('allows nothing before the item is read, then what its level allows', async () => {
    vi.mocked(getOntology).mockResolvedValue({ access: { level: 'edit', owner: null } } as never);
    const { result } = read('o-1');
    expect(result.current.canEdit).toBe(false);
    await waitFor(() => expect(result.current.canEdit).toBe(true));
    expect(result.current.canShare).toBe(false);
  });

  it('never uses the answer of another item', async () => {
    vi.mocked(getOntology).mockResolvedValueOnce({ access: { level: 'edit', owner: null } } as never).mockReturnValueOnce(new Promise(() => undefined));
    const { result, rerender } = read('o-1');
    await waitFor(() => expect(result.current.canEdit).toBe(true));
    rerender({ id: 'o-2' });
    expect(result.current.canEdit).toBe(false);
  });

  it('allows nothing when it cannot be read, and asks nothing when it is not needed', async () => {
    vi.mocked(getSemanticModel).mockRejectedValue(new Error('No'));
    const { result } = read('m-1', true, 'semantic_model');
    await waitFor(() => expect(getSemanticModel).toHaveBeenCalledWith('m-1'));
    expect(result.current.canEdit).toBe(false);
    read('o-1', false);
    expect(getOntology).not.toHaveBeenCalled();
  });
});
