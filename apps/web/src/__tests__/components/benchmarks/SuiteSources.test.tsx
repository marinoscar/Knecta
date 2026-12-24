/** A benchmark suite over several connections lists them (#649). */
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { SuiteInstallPanel } from '../../../components/benchmarks/suite/SuiteStatusPanels';
import { SuiteLayerCards } from '../../../components/benchmarks/suite/SuiteLayerCards';
import type { BenchmarkSuiteDetail } from '../../../types/benchmarks';

const sources = [
  { key: 'erp', title: 'ERP', tables: 4, databaseName: 'knecta_benchmark_two_sources' },
  { key: 'support', title: 'Support', tables: 1, databaseName: null },
];
const suite = (over: Partial<BenchmarkSuiteDetail>) =>
  ({
    key: 'knecta-two-sources', version: 1, title: 'Knecta two sources', description: '', kind: 'built_in', state: 'factory', categories: {}, changelog: [],
    counts: { questions: 18, categories: 8, verifiedQueries: 2, valuePhrases: 5, tables: 7, rows: 915, datasets: 7, relationships: 6, metrics: 3 },
    install: null, versionMismatch: false, semantics: null, ontology: null, valueIndex: null,
    layers: {
      data: { editable: false, databaseName: 'knecta_benchmark', dataFingerprint: null }, semanticModel: { editable: true, id: null },
      ontology: { editable: true, id: null }, questions: { editable: false, count: 18 },
    },
    ...over,
  }) as BenchmarkSuiteDetail;

const cards = (over: Partial<BenchmarkSuiteDetail>) =>
  render(
    <SuiteLayerCards suite={suite(over)} model={null} ontology={null} canOperate={false} canWriteOntology={false} canOpenModel={false} canOpenOntology={false}
      operationBlocked={null} rebuilding={false} togglingAvailability={false} onReloadData={vi.fn()} onRebuild={vi.fn()} onAvailabilityChange={vi.fn()} onViewQuestions={vi.fn()} />,
  );

describe('suite sources', () => {
  it('lists the connections of the suite with their tables and database', () => {
    cards({ sources });
    const items = within(screen.getByRole('list', { name: 'Connections' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['ERP: 4 tables, database knecta_benchmark_two_sources', 'Support: 1 table, database not recorded']);
  });

  it.each([[null], [undefined]])('keeps the one database line with sources %s', (none) => {
    cards({ sources: none });
    expect(screen.getByText(/^Database knecta_benchmark on the Knecta PostgreSQL server/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Connections' })).not.toBeInTheDocument();
  });

  it('says before installing that it creates several databases', () => {
    render(<SuiteInstallPanel suite={suite({ sources })} canInstall starting={false} onInstall={vi.fn()} />);
    expect(screen.getByText(/^2 separate PostgreSQL databases .*ERP \(4 tables\), Support \(1 table\)\.$/)).toBeInTheDocument();
  });
});
