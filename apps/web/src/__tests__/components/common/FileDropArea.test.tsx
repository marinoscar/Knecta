/** The two ways FileDropArea takes files: the `row` of one file and the `list` section of several (#1337). */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { FileDropArea } from '../../../components/common/FileDropArea';

const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')];
const common = { title: 'Your files', hint: 'PDF or text.', accept: '.txt', inputLabel: 'Files to add' };
const input = () => screen.getByLabelText('Files to add') as HTMLInputElement;

describe('FileDropArea, row', () => {
  it('takes one file, picked or dropped', async () => {
    const onFile = vi.fn();
    render(<FileDropArea {...common} onFile={onFile} />);
    expect(input()).not.toHaveAttribute('multiple');
    await userEvent.setup().upload(input(), files[0]);
    fireEvent.drop(screen.getByRole('group', { name: 'Your files' }), { dataTransfer: { files } });
    expect(onFile.mock.calls).toEqual([[files[0]], [files[0]]]);
    expect(screen.getByRole('button', { name: 'Choose a file' })).toHaveAccessibleDescription('PDF or text.');
  });
});

describe('FileDropArea, list', () => {
  const show = (over: { disabled?: boolean; tapOnly?: boolean } = {}) => {
    const onFiles = vi.fn();
    render(
      <FileDropArea {...common} {...over} layout="list" buttonLabel="Add files" onFiles={onFiles}>
        <p>a row below</p>
      </FileDropArea>,
    );
    return { onFiles, section: screen.getByRole('region', { name: 'Your files' }) };
  };

  it('is a named section with its button and rows, and takes several files at once', async () => {
    const { onFiles, section } = show();
    expect(within(section).getByText('a row below')).toBeInTheDocument();
    const button = within(section).getByRole('button', { name: 'Add files' });
    expect(button).toHaveAccessibleDescription('PDF or text.');
    expect(button).toHaveStyle({ minHeight: '44px' });
    await userEvent.setup().upload(input(), files);
    // Dropped on a row inside, not only on the heading
    fireEvent.drop(within(section).getByText('a row below'), { dataTransfer: { files } });
    expect(onFiles.mock.calls).toEqual([[files], [files]]);
  });

  it('takes nothing while disabled', () => {
    const { onFiles, section } = show({ disabled: true });
    fireEvent.drop(section, { dataTransfer: { files } });
    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add files' })).toBeDisabled();
  });

  it('takes no drop where it is tap only', () => {
    const { onFiles, section } = show({ tapOnly: true });
    fireEvent.drop(section, { dataTransfer: { files } });
    expect(onFiles).not.toHaveBeenCalled();
  });
});
