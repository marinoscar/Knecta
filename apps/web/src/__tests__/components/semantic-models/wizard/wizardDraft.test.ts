import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContextDraft } from '../../../../components/semantic-models/context/contextDraft';
import { tableKey, type SelectedTable } from '../../../../components/semantic-models/wizard/useTableSelection';
import { clearWizardDraft, countSelection, readWizardDraft, writeWizardDraft, type WizardDraft } from '../../../../components/semantic-models/wizard/wizardDraft';

const table = (connectionId: string, database: string, name: string): SelectedTable => ({ connectionId, database, schema: 'public', table: name });
const draftOf = (tables: SelectedTable[]): WizardDraft => ({
  selection: new Map(tables.map((t) => [tableKey(t), t])),
  place: { screen: 'tables', connectionId: 'c-1', database: 'ventas' },
  step: 0,
  name: 'Ventas y clientes',
  description: 'Pedidos',
  context: createContextDraft([{ kind: 'text', title: '', text: 'Un pedido es una venta.' }]),
});

describe('wizardDraft', () => {
  afterEach(clearWizardDraft);

  it('gives back what was written until it is cleared', () => {
    expect(readWizardDraft()).toBeNull();
    const draft = draftOf([table('c-1', 'ventas', 'orders')]);
    writeWizardDraft(draft);
    expect(readWizardDraft()).toBe(draft);

    // The context is the live object: later typing is in the draft
    draft.context.setText('Otra cosa.');
    expect(readWizardDraft()?.context.text()).toBe('Otra cosa.');

    clearWizardDraft();
    expect(readWizardDraft()).toBeNull();
  });

  it('writes nothing to the storage of the browser', () => {
    const writes = [localStorage, sessionStorage].map((storage) => vi.spyOn(storage, 'setItem').mockClear());
    writeWizardDraft(draftOf([table('c-1', 'ventas', 'orders')]));
    clearWizardDraft();
    writes.forEach((write) => expect(write).not.toHaveBeenCalled());
  });
});

describe('countSelection', () => {
  it('counts a connection with a database as one source', () => {
    expect(countSelection([])).toEqual({ tables: 0, sources: 0 });
    expect(countSelection([table('c-1', 'ventas', 'orders'), table('c-1', 'ventas', 'customers')])).toEqual({ tables: 2, sources: 1 });
    // Two databases of one connection are two sources
    expect(countSelection([table('c-1', 'ventas', 'orders'), table('c-1', 'inventario', 'stock'), table('c-2', 'ventas', 'orders')])).toEqual({ tables: 3, sources: 3 });
  });
});
