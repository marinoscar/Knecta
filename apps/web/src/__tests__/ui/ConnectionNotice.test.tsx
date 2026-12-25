import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from '../utils/test-utils';
import { CATCHES_UP, ConnectionNotice } from '../../ui';

describe('ConnectionNotice', () => {
  it('is a status with "Connection lost." and the sentence of the caller, never an alert', () => {
    render(<ConnectionNotice>This does not stop the build. {CATCHES_UP}</ConnectionNotice>);
    expect(screen.getByRole('status')).toHaveTextContent(`Connection lost. This does not stop the build. ${CATCHES_UP}`);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('is a warning, not an error, with its icon', () => {
    render(<ConnectionNotice>Text.</ConnectionNotice>);
    const notice = screen.getByRole('status');
    expect(notice.className).toMatch(/Warning/);
    expect(notice.className).not.toMatch(/Error/);
    expect(screen.getByTestId('WifiOffIcon')).toBeInTheDocument();
  });
});
