/** SMQ.19 (#482): step 1 of the domain suggestion, from database schemas (no model call). */
import { humaniseSchemaName, isTechnicalTable, schemaDomains } from '../schema-domains';

const ds = (name: string, schema: string | null, table: string | null = name) => ({ name, schema, table });

describe('schemaDomains (SMQ.19)', () => {
  it('gives one candidate per schema with a humanised name when the tables span schemas', () => {
    const r = schemaDomains([
      ds('orders', 'Sales'),
      ds('customers', 'Sales'),
      ds('employees', 'HumanResources'),
    ]);
    expect(r.domains.map((d) => d.name)).toEqual(['Sales', 'Human resources']);
    expect(r.domains.every((d) => d.origin === 'schema' && d.status === 'suggested')).toBe(true);
    expect(r.assignments.orders.domain).toBe('Sales');
    expect(r.assignments.employees.domain).toBe('Human resources');
    expect(r.assignments.employees.reason).toContain('HumanResources');
  });

  it('gives nothing for a single schema', () => {
    const r = schemaDomains([ds('a', 'Sales'), ds('b', 'Sales')]);
    expect(r.domains).toEqual([]);
    expect(r.assignments).toEqual({ a: { domain: null }, b: { domain: null } });
  });

  it('gives nothing when the datasets have no schema', () => {
    expect(schemaDomains([ds('a', null), ds('b', null)]).domains).toEqual([]);
  });

  it.each(['dbo', 'public', 'DBO', 'Public'])('never makes the default schema %s a domain when others exist', (def) => {
    const r = schemaDomains([ds('x', def), ds('orders', 'Sales'), ds('y', 'Production')]);
    expect(r.domains.map((d) => d.name)).toEqual(['Sales', 'Production']);
    expect(r.assignments.x.domain).toBeNull();
  });

  it('leaves technical tables unassigned even in a business schema', () => {
    const r = schemaDomains([ds('orders', 'Sales'), ds('audit', 'Sales', 'Audit'), ds('p', 'Production')]);
    expect(r.technical).toEqual(['audit']);
    expect(r.assignments.audit.domain).toBeNull();
  });

  it('treats the suffix rule as default-schema only', () => {
    expect(isTechnicalTable('dbo', 'order_history')).toBe(true);
    expect(isTechnicalTable('Sales', 'order_history')).toBe(false);
    expect(isTechnicalTable('Sales', null)).toBe(false);
  });

  it('humanises schema names', () => {
    expect(humaniseSchemaName('HumanResources')).toBe('Human resources');
    expect(humaniseSchemaName('sales_ops')).toBe('Sales ops');
    expect(humaniseSchemaName('Production')).toBe('Production');
    expect(humaniseSchemaName('HRData')).toBe('HR data');
  });

  it('an AdventureWorks-like fixture gives 5 domains and 3 unassigned technical tables', () => {
    const datasets = [
      ds('SalesOrderHeader', 'Sales'),
      ds('Customer', 'Sales'),
      ds('Product', 'Production'),
      ds('WorkOrder', 'Production'),
      ds('Person', 'Person'),
      ds('Address', 'Person'),
      ds('Employee', 'HumanResources'),
      ds('Department', 'HumanResources'),
      ds('PurchaseOrderHeader', 'Purchasing'),
      ds('Vendor', 'Purchasing'),
      ds('ErrorLog', 'dbo'),
      ds('DatabaseLog', 'dbo'),
      ds('AWBuildVersion', 'dbo'),
    ];
    const r = schemaDomains(datasets);
    expect(r.domains.map((d) => d.name)).toEqual(['Sales', 'Production', 'Person', 'Human resources', 'Purchasing']);
    const unassigned = Object.entries(r.assignments).filter(([, a]) => !a.domain).map(([n]) => n);
    expect(unassigned.sort()).toEqual(['AWBuildVersion', 'DatabaseLog', 'ErrorLog']);
    expect(r.technical.sort()).toEqual(['AWBuildVersion', 'DatabaseLog', 'ErrorLog']);
  });
});
