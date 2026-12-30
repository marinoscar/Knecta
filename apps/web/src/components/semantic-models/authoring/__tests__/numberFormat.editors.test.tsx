/**
 * The number format of a field or metric (NF.5, #1489): the shared section,
 * the exact stored shape every editor writes, and what stands in the way of a save.
 */
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../../__tests__/utils/test-utils';
import type { ModelElement } from '../../../../services/semanticModelElements';
import { MetricPanel } from '../../review/MetricPanel';
import { applyFieldEdit, fieldValues } from '../../review/datasetDocument';
import { keepOwnValues, metricValues, withMetricValue } from '../../review/metricDocument';
import { FieldForm } from '../dataset/FieldForm';
import { withNumberFormat } from '../dataset/datasetDraft';
import { NumberFormatInput } from '../NumberFormatInput';
import { formatExample, mayBeNumber, numberFormatMissing, numberFormatWords, withKind, type StoredNumberFormat } from '../numberFormatValue';

const FOREIGN = { vendor_name: 'SNOWFLAKE', data: '{"keep":"me"}' };
const knecta = (data: Record<string, unknown>) => ({ vendor_name: 'COMMON', data: JSON.stringify({ knecta: data }) });
const expr = { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.total_amount)' }] };
const USD: StoredNumberFormat = { kind: 'amount', decimals: 2, currency: 'USD' };
const data = (element: any) => JSON.parse(element.custom_extensions.find((e: any) => e.vendor_name === 'COMMON').data).knecta;

describe('number format values', () => {
  it('keeps only what another kind takes', () => {
    expect(withKind(USD, 'percent')).toEqual({ kind: 'percent', decimals: 2 });
    expect(withKind(USD, 'year')).toEqual({ kind: 'year' });
    expect(withKind(null, 'amount')).toEqual({ kind: 'amount', decimals: 2 });
    expect(withKind(null, 'percent')).toEqual({ kind: 'percent', decimals: 1 });
    expect(withKind(null, 'number')).toEqual({ kind: 'number' });
    expect(withKind({ kind: 'unit', unit: 'kg' }, 'count')).toEqual({ kind: 'count' });
    expect(withKind(USD, null)).toBeNull();
  });

  it('says what is missing', () => {
    expect(numberFormatMissing({ kind: 'percent' })).toBe('Choose how the value is stored to save.');
    expect(numberFormatMissing({ kind: 'unit' })).toBe('Give the unit to save.');
    expect(numberFormatMissing(USD)).toBeNull();
    expect(numberFormatMissing(null)).toBeNull();
  });

  it('writes the example through the number formatter', () => {
    expect(formatExample(USD, undefined, 'en-US')).toEqual({ text: '$1,234,567.89', note: null });
    expect(formatExample({ kind: 'year' }, undefined, 'en-US')?.text).toBe('2026');
    expect(formatExample({ kind: 'code' }, undefined, 'en-US')?.text).toBe('10452');
    expect(formatExample({ kind: 'percent', decimals: 1, percent_scale: 'fraction' }, undefined, 'en-US')).toEqual({ text: '12.5%', note: 'for the stored value 0.125' });
    expect(formatExample({ kind: 'percent', decimals: 1, percent_scale: 'percent' }, undefined, 'en-US')).toEqual({ text: '12.5%', note: 'for the stored value 12.5' });
    expect(formatExample(USD, 12480350.75, 'en-US')?.text).toBe('$12,480,350.75');
    expect(formatExample({ kind: 'percent' })).toBeNull();
  });

  it('puts a format in words, from either shape', () => {
    expect(numberFormatWords(USD)).toBe('Amount, 2 decimals, USD');
    expect(numberFormatWords({ kind: 'percent', decimals: 1, percentScale: 'fraction' })).toBe('Percent, 1 decimal, 0.125 means 12.5%');
    expect(numberFormatWords({ kind: 'unit', unit: 'kg' })).toBe('With a unit, kg');
    expect(numberFormatWords(undefined)).toBeNull();
  });

  it('knows which data types cannot be numbers', () => {
    for (const type of ['', 'integer', 'NUMBER(38,0)', 'double precision', 'money', 'something_else']) expect(mayBeNumber(type)).toBe(true);
    for (const type of ['varchar', 'character varying', 'date', 'timestamp_ntz', 'boolean', 'uuid']) expect(mayBeNumber(type)).toBe(false);
  });
});

describe('the stored shape', () => {
  const metric = { name: 'average_order_value', expression: expr, custom_extensions: [FOREIGN, knecta({ label: 'Average order value' })] };

  it('writes number_format beside the display name and keeps every other entry', () => {
    const next = withMetricValue(metric, 'numberFormat', USD) as any;
    expect(data(next)).toEqual({ label: 'Average order value', number_format: USD });
    expect(next.custom_extensions[0]).toEqual(FOREIGN);
    expect(metricValues(next).numberFormat).toEqual(USD);
    expect(data(withMetricValue(next, 'numberFormat', null))).toEqual({ label: 'Average order value' });
  });

  it('leaves no empty extension behind for "Automatic"', () => {
    const plain = { name: 'm', expression: expr };
    expect(withMetricValue(withMetricValue(plain, 'numberFormat', USD), 'numberFormat', null)).toEqual(plain);
    expect(withNumberFormat(withNumberFormat({ name: 'f' }, USD), null)).toEqual({ name: 'f' });
  });

  it('sends an unchanged format of a field as it is stored', () => {
    const extensions = [{ vendor_name: 'COMMON', data: '{"knecta": {"number_format": {"decimals": 2, "kind": "amount"}, "data_type": "numeric"}}' }];
    const doc = { semantic_model: [{ name: 'm', datasets: [{ name: 'orders', fields: [{ name: 'total', expression: expr, custom_extensions: extensions }] }] }] };
    const values = fieldValues(doc.semantic_model[0].datasets[0].fields[0]);
    const field = (applyFieldEdit(doc, 'orders.total', { ...values, description: 'Total.' }) as any).semantic_model[0].datasets[0].fields[0];
    expect(field.custom_extensions).toEqual(extensions);
    const cleared = (applyFieldEdit(doc, 'orders.total', { ...values, numberFormat: null }) as any).semantic_model[0].datasets[0].fields[0];
    expect(data(cleared)).toEqual({ data_type: 'numeric' });
  });

  it('keeps the number format a person set when an AI draft replaces the metric', () => {
    const own = withMetricValue({ name: 'x', expression: expr }, 'numberFormat', USD);
    expect(metricValues(keepOwnValues({ name: 'y', expression: expr }, own)).numberFormat).toEqual(USD);
  });
});

function Controlled({ start = null, onValue, ...rest }: { start?: StoredNumberFormat | null; onValue?: (v: StoredNumberFormat | null) => void; readOnly?: boolean; error?: string }) {
  const [value, setValue] = useState(start);
  return (
    <NumberFormatInput
      {...rest}
      value={value}
      onChange={(next) => {
        setValue(next);
        onValue?.(next);
      }}
    />
  );
}

const section = () => screen.getByRole('region', { name: 'Number format' });
const kind = () => within(section()).getByRole('combobox', { name: 'Kind' });
const example = () => within(section()).getByRole('status');
async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(kind());
  await user.click(await screen.findByRole('option', { name }));
}

describe('NumberFormatInput', () => {
  it('is Automatic by default, with no example', () => {
    render(<Controlled />);
    expect(section()).toHaveTextContent('Knecta chooses from the query and the values.');
    expect(within(section()).queryByRole('status')).not.toBeInTheDocument();
    expect(within(section()).queryByLabelText('Decimals')).not.toBeInTheDocument();
  });

  it('takes decimals and a currency for an amount, and the example follows', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Controlled onValue={onValue} />);
    await choose(user, 'Amount');
    expect(within(section()).getByLabelText('Decimals')).toHaveValue('2');
    expect(example()).toHaveTextContent('1,234,567.89');
    await user.click(within(section()).getByRole('combobox', { name: 'Currency (optional)' }));
    await user.keyboard('USD{Enter}');
    expect(onValue).toHaveBeenLastCalledWith(USD);
    expect(example()).toHaveTextContent('$1,234,567.89');
    await user.clear(within(section()).getByLabelText('Decimals'));
    await user.type(within(section()).getByLabelText('Decimals'), '0');
    expect(example()).toHaveTextContent('$1,234,568');
    await choose(user, 'Year');
    expect(onValue).toHaveBeenLastCalledWith({ kind: 'year' });
    expect(within(section()).queryByLabelText('Decimals')).not.toBeInTheDocument();
    expect(example()).toHaveTextContent('2026');
  });

  it('asks how a percent is stored, by keyboard too', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Controlled onValue={onValue} />);
    await choose(user, 'Percent');
    const group = within(section()).getByRole('radiogroup', { name: /How the value is stored/ });
    expect(within(group).queryByRole('radio', { checked: true })).not.toBeInTheDocument();
    expect(section()).toHaveTextContent('Choose how the value is stored.');
    expect(example()).toHaveTextContent('Shown once you choose how the value is stored.');
    within(group).getByRole('radio', { name: '12.5 means 12.5%' }).focus();
    await user.keyboard(' ');
    expect(onValue).toHaveBeenLastCalledWith({ kind: 'percent', decimals: 1, percent_scale: 'percent' });
    expect(example()).toHaveTextContent('12.5%for the stored value 12.5');
  });

  it('takes a unit', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Controlled onValue={onValue} />);
    await choose(user, 'With a unit');
    await user.type(within(section()).getByRole('textbox', { name: /^Unit/ }), 'kg');
    expect(onValue).toHaveBeenLastCalledWith({ kind: 'unit', unit: 'kg' });
    expect(example()).toHaveTextContent('kg');
  });

  it('shows the problem of the API and changes nothing when read only', () => {
    render(<Controlled readOnly start={USD} error='number_format: "currency" must be three capital letters' />);
    expect(section()).toHaveTextContent('must be three capital letters');
    expect(within(section()).getByLabelText('Decimals')).toHaveAttribute('readonly');
  });
});

describe('where it shows', () => {
  const form = (fragment: Record<string, unknown>, problems: { pointer: string; message: string }[] = []) => (
    <FieldForm
      fragment={fragment}
      onChange={() => {}}
      nameLocked={null}
      isNew={false}
      readOnly={false}
      textsOnly
      problems={problems}
      fieldProps={(pointer, helper) => ({ error: false, helperText: problems.filter((p) => p.pointer === pointer).map((p) => p.message).join(' ') || helper })}
    />
  );

  it('is in the field form for a number or an unknown type, or when a format is stored', () => {
    const { unmount } = render(form({ name: 'status', expression: expr, custom_extensions: [knecta({ data_type: 'varchar' })] }));
    expect(screen.queryByRole('region', { name: 'Number format' })).not.toBeInTheDocument();
    unmount();
    render(form({ name: 'status', expression: expr, custom_extensions: [knecta({ data_type: 'varchar', number_format: { kind: 'code' } })] }));
    // Also without access to the connection
    expect(within(section()).getByRole('combobox', { name: 'Kind' })).not.toHaveAttribute('aria-disabled');
  });

  it('shows its own problem at its section, not at the data type', () => {
    render(form({ name: 'total', expression: expr }, [{ pointer: '/custom_extensions', message: 'number_format: "unit" is required with kind "unit"' }]));
    expect(section()).toHaveTextContent('is required with kind "unit"');
    expect(screen.getByLabelText('Data type')).toHaveAccessibleDescription('For example: integer, varchar, timestamp');
  });

  it('is shown in words in the metric panel', () => {
    const metric = { id: 'm', kind: 'metric', key: 'aov', name: 'aov', dataset: null, summary: { numberFormat: { ...USD, source: 'model' } }, reviewStatus: 'needs_review', checkStatus: 'not_checked', reasonCode: null, evidence: {}, inModel: true } as unknown as ModelElement;
    render(<MetricPanel modelId="m1" metric={metric} canWrite={false} onAccept={() => {}} onReject={() => {}} onEdit={() => {}} onRecheck={() => {}} onViewYaml={() => {}} onClose={() => {}} />);
    expect(screen.getByText('Amount, 2 decimals, USD')).toBeInTheDocument();
  });
});
