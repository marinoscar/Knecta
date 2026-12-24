/**
 * Gold semantic model of the two-source suite (#649). Every dataset names its
 * connection (`source_key`), and two relationships cross from one to the
 * other: `from` is the many side, as everywhere.
 */
import { setKnectaValues } from '../../../semantic-models/agent/osi/knecta-extensions';
import { setSourceKey } from '../../../semantic-models/sources/dataset-source';
import type { OSIDataset, OSIField, OSIMetric, OSIRelationship, OSISemanticModel } from '../../../semantic-models/agent/osi/types';

export const ERP = { key: 'erp', schema: 'bench_erp' };
export const SUPPORT = { key: 'support', schema: 'bench_support' };

type FieldSpec = [name: string, type: 'text' | 'integer' | 'numeric' | 'date', description: string, synonyms?: string[]];

function field([name, type, description, synonyms = []]: FieldSpec): OSIField {
  const f: OSIField = {
    name,
    label: name.replace(/_/g, ' '),
    description,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
    ...(type === 'date' ? { dimension: { is_time: true } } : {}),
    ai_context: { synonyms },
  };
  setKnectaValues(f as unknown as Record<string, unknown>, { data_type: type });
  return f;
}

function dataset(at: typeof ERP, name: string, key: string, description: string, synonyms: string[], fields: FieldSpec[]): OSIDataset {
  const d: OSIDataset = {
    name,
    source: `${at.schema}.${name}`,
    label: name.replace(/_/g, ' '),
    description,
    primary_key: [key],
    fields: fields.map(field),
    ai_context: { synonyms },
  };
  setSourceKey(d, at.key);
  return d;
}

const rel = (name: string, from: string, column: string, to: string, toColumn: string, note?: string): OSIRelationship => ({
  name,
  from,
  to,
  from_columns: [column],
  to_columns: [toColumn],
  ...(note ? { ai_context: note } : {}),
});

/**
 * A relationship between the two connections, with what its proof records in
 * the document. The install runs that proof before anything uses the model
 * and fails unless it passes, so the installed model equals this one.
 */
function crossing(name: string, from: string, column: string, to: string, toColumn: string, note: string): OSIRelationship {
  const r = rel(name, from, column, to, toColumn, note);
  setKnectaValues(r as unknown as Record<string, unknown>, { check_status: 'passed', cardinality: 'many_to_one', cross_source: true });
  return r;
}

const metric = (name: string, expression: string, description: string, synonyms: string[]): OSIMetric => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] },
  description,
  ai_context: { synonyms },
});

/** Relationships between the two connections: proven at install before anything uses them. */
export const CROSSING_RELATIONSHIPS = ['tickets_to_customers', 'tickets_to_products'];

export function buildTwoSourcesModel(): OSISemanticModel {
  return {
    semantic_model: [
      {
        name: 'knecta_two_sources',
        description: 'Invented software reseller: sales in an ERP database, support tickets and web traffic in another database.',
        ai_context: {
          instructions: 'Net revenue is the sum of order_items.line_total on orders whose status is not Cancelled; gross revenue includes them.',
          synonyms: ['reseller', 'sales and support'],
        },
        datasets: [
          dataset(ERP, 'customers', 'customer_code', 'Customers of the reseller, one row per customer.', ['clients', 'accounts'], [
            ['customer_code', 'text', 'Customer code, for example CUS-1037.'],
            ['customer_name', 'text', 'Customer name.', ['client']],
            ['segment', 'text', 'Size segment: Enterprise, Mid-market or Small business.', ['customer type']],
            ['region', 'text', 'Sales region: North, South, East or West.', ['area']],
          ]),
          dataset(ERP, 'products', 'product_code', 'Products the reseller sells.', ['items'], [
            ['product_code', 'text', 'Product code, for example PRD-1037.'],
            ['product_name', 'text', 'Product name.'],
            ['category', 'text', 'Product category: Backup, Networking, Security or Storage.', ['product line']],
            ['unit_price', 'numeric', 'Price of one unit.', ['list price']],
          ]),
          dataset(ERP, 'orders', 'order_id', 'Customer orders, one row per order.', ['sales orders', 'purchases'], [
            ['order_id', 'integer', 'Order identifier.'],
            ['customer_code', 'text', 'Customer who placed the order.'],
            ['order_date', 'date', 'Day the order was placed.'],
            ['status', 'text', 'Order status: Open, Shipped or Cancelled.'],
          ]),
          dataset(ERP, 'order_items', 'order_item_id', 'Lines of the orders, one row per product on an order.', ['order lines'], [
            ['order_item_id', 'integer', 'Order line identifier.'],
            ['order_id', 'integer', 'Order the line belongs to.'],
            ['product_code', 'text', 'Product sold.'],
            ['quantity', 'integer', 'Units sold.', ['units']],
            ['line_total', 'numeric', 'Amount of the line.', ['revenue', 'sales']],
          ]),
          dataset(SUPPORT, 'agents', 'agent_id', 'Support agents.', ['support staff'], [
            ['agent_id', 'integer', 'Agent identifier.'],
            ['agent_name', 'text', 'Agent name.'],
            ['team', 'text', 'Support team: Billing desk, Field support or Technical desk.', ['desk']],
          ]),
          dataset(SUPPORT, 'tickets', 'ticket_id', 'Support tickets, one row per ticket.', ['support requests', 'cases'], [
            ['ticket_id', 'integer', 'Ticket identifier.'],
            ['customer_ref', 'text', 'Customer code of the customer who opened the ticket.'],
            ['product_ref', 'text', 'Product code of the product the ticket is about; empty when it is about none.'],
            ['agent_id', 'integer', 'Agent who handled the ticket.'],
            ['opened_on', 'date', 'Day the ticket was opened.', ['opened']],
            ['priority', 'text', 'Priority: Low, Normal, High or Urgent.'],
            ['status', 'text', 'Ticket status: Open or Closed.'],
            ['hours_spent', 'numeric', 'Hours the agent worked on the ticket.', ['support hours', 'effort']],
          ]),
          dataset(SUPPORT, 'web_sessions', 'session_id', 'Anonymous visits to the web site. A session names no customer.', ['web traffic', 'visits'], [
            ['session_id', 'integer', 'Session identifier.'],
            ['started_on', 'date', 'Day of the visit.'],
            ['landing_page', 'text', 'First page of the visit.'],
            ['page_views', 'integer', 'Pages seen in the session.'],
          ]),
        ],
        relationships: [
          rel('orders_to_customers', 'orders', 'customer_code', 'customers', 'customer_code'),
          rel('order_items_to_orders', 'order_items', 'order_id', 'orders', 'order_id'),
          rel('order_items_to_products', 'order_items', 'product_code', 'products', 'product_code'),
          rel('tickets_to_agents', 'tickets', 'agent_id', 'agents', 'agent_id'),
          crossing('tickets_to_customers', 'tickets', 'customer_ref', 'customers', 'customer_code', 'The customer who opened the ticket.'),
          crossing('tickets_to_products', 'tickets', 'product_ref', 'products', 'product_code', 'The product the ticket is about.'),
        ],
        metrics: [
          metric('gross_revenue', 'SUM(order_items.line_total)', 'Revenue of all orders, cancelled ones included.', ['total sales']),
          metric('support_hours', 'SUM(tickets.hours_spent)', 'Hours worked on support tickets.', ['hours of support']),
          metric('open_ticket_rate', "SUM(CASE WHEN tickets.status = 'Open' THEN 1 ELSE 0 END) * 1.0 / COUNT(tickets.ticket_id)", 'Share of the tickets that are still open, from 0 to 1.', ['share of open tickets']),
        ],
      },
    ],
  };
}
