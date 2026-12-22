import { describe, it, expect, vi, afterEach } from 'vitest';
import { saveBlob } from '../../utils/saveBlob';

describe('saveBlob', () => {
  const { createObjectURL, revokeObjectURL } = window.URL;
  afterEach(() => {
    Object.assign(window.URL, { createObjectURL, revokeObjectURL });
    vi.restoreAllMocks();
  });

  it('clicks a link with the file name, then removes it and revokes the URL', () => {
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(window.URL, { createObjectURL: create, revokeObjectURL: revoke });
    let clicked: { href: string | null; download: string } | null = null;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked = { href: this.getAttribute('href'), download: this.download };
    });
    const blob = new Blob(['x']);
    saveBlob(blob, 'diagnostics.md');
    expect(create).toHaveBeenCalledWith(blob);
    expect(clicked).toEqual({ href: 'blob:x', download: 'diagnostics.md' });
    expect(revoke).toHaveBeenCalledWith('blob:x');
    expect(document.querySelector('a[download]')).toBeNull();
  });
});
