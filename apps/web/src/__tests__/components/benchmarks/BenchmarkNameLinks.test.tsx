// The benchmark names on the Benchmarks page and the suite page link to the detail page (issue #253).
import { describe, it, expect, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { BenchmarksTable } from '../../../components/benchmarks/BenchmarksTable';
import { SuiteBenchmarksList } from '../../../components/benchmarks/suite/SuiteBenchmarksList';
import { THREE_ARMS, benchmarkOf } from '../../utils/benchmarkFixtures';
import { EVENING_BEFORE, useFixedZone } from '../../utils/zone';

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe.each([1440, 390])('benchmark name links at %i px', (width) => {
  it('BenchmarksTable', () => {
    restore = mockViewportWidth(width);
    render(<BenchmarksTable items={[benchmarkOf(THREE_ARMS)]} suites={[]} />);
    expect(screen.getByRole('link', { name: 'DA3 guards, full suite' })).toHaveAttribute('href', '/admin/settings/benchmarks/b1');
  });

  it('SuiteBenchmarksList', () => {
    restore = mockViewportWidth(width);
    render(<SuiteBenchmarksList items={[benchmarkOf(THREE_ARMS)]} />);
    expect(screen.getByRole('link', { name: 'DA3 guards, full suite' })).toHaveAttribute('href', '/admin/settings/benchmarks/b1');
  });
});

describe("a suite's benchmarks, in the profile zone", () => {
  useFixedZone();

  it('shows when each started', () => {
    render(<SuiteBenchmarksList items={[{ ...benchmarkOf(THREE_ARMS), startedAt: EVENING_BEFORE }]} />);
    expect(screen.getByText('Dec 19, 20:00')).toBeInTheDocument();
  });
});
