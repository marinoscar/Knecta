/** Review tests of the SQL editor (#672) with the real CodeMirror: its label, its line marks, read-only. */
import { describe, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { render } from '../../../__tests__/utils/test-utils';
import { SqlCodeEditor } from '../../SqlCodeEditor';

const SQL = 'SELECT a\nFROM public.t;\nDELETE FROM public.t';

describe('SqlCodeEditor', () => {
  it('gives the text box the label, and a line number per line', async () => {
    const { container } = render(<SqlCodeEditor value={SQL} onChange={() => undefined} aria-label="Query" />);
    await waitFor(() => expect(container.querySelector('.cm-content')).toHaveAttribute('aria-label', 'Query'));
    expect(container.querySelector('.cm-content')).toHaveAttribute('contenteditable', 'true');
    expect(container.querySelector('.cm-lineNumbers')).not.toBeNull();
  });

  it('marks the line of a problem, and ignores a line the text does not have', async () => {
    const { container, rerender } = render(
      <SqlCodeEditor value={SQL} marks={[{ line: 3, column: 1, severity: 'error', message: 'DELETE changes data.' }, { line: 99, severity: 'error', message: 'gone' }]} />,
    );
    await waitFor(() => expect(container.querySelectorAll('.cm-sql-line-error')).toHaveLength(1));
    expect(container.querySelector('.cm-sql-line-error')?.textContent).toContain('DELETE');
    rerender(<SqlCodeEditor value={SQL} marks={[]} />);
    await waitFor(() => expect(container.querySelectorAll('.cm-sql-line-error')).toHaveLength(0));
  });

  it('cannot be typed in when read-only', async () => {
    const { container } = render(<SqlCodeEditor value={SQL} readOnly aria-label="Query of the dataset" />);
    await waitFor(() => expect(container.querySelector('.cm-content')).toHaveAttribute('contenteditable', 'false'));
  });
});
