/**
 * SMQ.19 (#482): the domains are display-only. Changing or removing them
 * changes no model hash, no element content and no inline (prompt/graph) shape.
 */
import { shopModel } from '../../elements/__tests__/fixtures';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { inlineKnectaDocument, withKnectaInline } from '../../agent/osi/knecta-extensions';
import { hashSemanticModel } from '../../utils/semantic-model-hash';
import { planReconcile } from '../../elements/reconcile-elements';
import { extractElements } from '../../elements/element-document';
import { DomainEntry, readDomains, writeDomains } from '../domain-document';

function stored(): any {
  const raw = shopModel();
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document;
}
const entry = (name: string): DomainEntry => ({ name, description: `${name} desc`, origin: 'ai', status: 'suggested' });
const withDomains = (doc: any) =>
  writeDomains(doc, [entry('Sales'), entry('Ops')], {
    orders: { domain: 'Sales', reason: 'domain_reason text' },
    customers: { domain: 'Sales' },
    notes: { domain: 'Ops' },
  });

/** The whole value as text: extension data is a JSON string, so a key hides inside it. */
const text = (v: unknown) => JSON.stringify(v);

describe('domains are display-only (SMQ.19)', () => {
  it('leaves the model hash equal when domains are added, changed or removed', () => {
    const plain = stored();
    const a = withDomains(plain);
    const b = writeDomains(a, [entry('Renamed'), entry('Ops')], { orders: { domain: 'Renamed' }, customers: { domain: 'Ops' } });
    const c = writeDomains(b, [], {});
    const hash = hashSemanticModel(plain);
    expect(hashSemanticModel(a)).toBe(hash);
    expect(hashSemanticModel(b)).toBe(hash);
    expect(hashSemanticModel(c)).toBe(hash);
    expect(readDomains(a).domains).toHaveLength(2); // they really are in the document
  });

  it('leaves element content equal: a reconcile with markEdits plans nothing', () => {
    const plain = stored();
    const rows = extractElements(plain).map((e, i) => ({ id: `r${i}`, kind: e.kind, key: e.key, inModel: true }));
    const a = withDomains(plain);
    expect(planReconcile({ previous: plain, next: a, rows, markEdits: true })).toEqual({
      create: [], remove: [], rename: [], reinstate: [], edited: [], joinEdited: [], formulaEdited: [],
    });
    const b = writeDomains(a, [entry('Other')], { orders: { domain: 'Other' } });
    expect(planReconcile({ previous: a, next: b, rows, markEdits: true }).edited).toEqual([]);
    expect(planReconcile({ previous: b, next: plain, rows, markEdits: true }).edited).toEqual([]);
    // the content strings are equal too
    const content = (d: any) => extractElements(d).map((e) => [e.kind, e.key, e.content]);
    expect(content(a)).toEqual(content(plain));
  });

  it('keeps domain keys out of inlineKnectaDocument and withKnectaInline, ai_context included', () => {
    const a: any = withDomains(stored());
    const inline = inlineKnectaDocument(a);
    const seen = text(inline);
    for (const k of ['domain', 'domain_reason', 'domains']) expect(seen).not.toContain(k);
    expect(seen).not.toContain('domain_reason text');
    expect(seen).not.toContain('Sales');
    // while the stored document does hold them
    expect(text(a)).toContain('domain_reason');
    for (const d of a.semantic_model[0].datasets) {
      const one = withKnectaInline(d, 'dataset');
      expect(text(one)).not.toContain('domain');
      expect(one.ai_context ?? {}).not.toHaveProperty('domain');
    }
  });

  it('keeps the Knecta values that are not domains when it drops the domains', () => {
    const a: any = withDomains(stored());
    const inline: any = inlineKnectaDocument(a);
    const orders = inline.semantic_model[0].datasets.find((d: any) => d.name === 'orders');
    expect(orders.label).toBe('Orders');
  });

  it('keeps the domains with keepDisplayOnly', () => {
    const a: any = withDomains(stored());
    const inline: any = inlineKnectaDocument(a, { keepDisplayOnly: true });
    expect(readDomains(inline).domains.map((d) => d.name)).toEqual(['Sales', 'Ops']);
    expect(readDomains(inline).assignments.orders.domain).toBe('Sales');
    const kept = withKnectaInline(a.semantic_model[0].datasets[1], 'dataset', { keepDisplayOnly: true });
    expect(text(kept)).toContain('domain');
    // and without it the dataset has none
    expect(text(withKnectaInline(a.semantic_model[0].datasets[1], 'dataset'))).not.toContain('domain');
  });
});
