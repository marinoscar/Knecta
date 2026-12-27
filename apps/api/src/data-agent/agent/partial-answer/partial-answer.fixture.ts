import type { AttributeNames, ConceptAttributes } from '../../../ontologies/business/business-attribute-terms';

/** Concepts of an invented shop, as `attributesNamed` reads them. */
export const attribute = (key: string, title: string, over: Partial<AttributeNames> = {}): AttributeNames => ({
  key,
  kind: 'attribute',
  title,
  displayName: `${/^\w+/.exec(key)} · ${title}`,
  definition: null,
  names: [title],
  status: 'none',
  ...over,
});

export const CLIENT_NAMES: ConceptAttributes = {
  key: 'Client',
  title: 'Client',
  names: ['Client', 'buyer'],
  fields: ['id', 'name', 'email'],
  attributes: [
    attribute('Client.has_loyalty_tier', 'Loyalty tier', { definition: 'The level of a client in the loyalty programme.' }),
    attribute('Client.has_email', 'Email', { status: 'mapped' }),
    attribute('Client.has_status', 'Status'),
    attribute('Client.advised_by', 'Advised by', { kind: 'relationship', displayName: 'Client is advised by Employee', names: ['Advised by', 'advisor'] }),
  ],
};

export const SUPPLIER_NAMES: ConceptAttributes = {
  key: 'Supplier',
  title: 'Supplier',
  names: ['Supplier', 'vendor'],
  fields: ['id', 'name', 'city'],
  attributes: [
    attribute('Supplier.risk_level', 'Risk level', { definition: 'How likely a supplier is to fail.' }),
    attribute('Supplier.has_status', 'Status'),
  ],
};
