import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { TimeZoneSync } from '../../../components/shell/TimeZoneSync';
import { AuthContext } from '../../../contexts/AuthContext';
import { browserTimeZone, getDisplayTimeZone, setPreferredTimeZone } from '../../../ui';

const signedIn = (timeZone: string | null) => (
  <AuthContext.Provider value={{ user: timeZone === null ? null : { timeZone } } as never}>
    <TimeZoneSync />
  </AuthContext.Provider>
);

afterEach(() => setPreferredTimeZone(null));

describe('TimeZoneSync', () => {
  it('feeds the display zone from the signed-in user, and back to the browser zone', () => {
    const view = render(signedIn('Asia/Kolkata'));
    expect(getDisplayTimeZone()).toBe('Asia/Kolkata');
    view.rerender(signedIn('Europe/Madrid'));
    expect(getDisplayTimeZone()).toBe('Europe/Madrid');
    view.rerender(signedIn(null));
    expect(getDisplayTimeZone()).toBe(browserTimeZone());
  });
});
