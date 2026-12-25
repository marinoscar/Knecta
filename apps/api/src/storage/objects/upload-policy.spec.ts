import {
  DEFAULT_ALLOWED_MIME_TYPES,
  DEFAULT_MAX_FILE_SIZE,
  parseAllowedMimeTypes,
  parseMaxFileSize,
  toUploadPolicy,
} from './upload-policy';

describe('upload-policy (#783)', () => {
  describe('parseAllowedMimeTypes', () => {
    it.each([undefined, '', '   ', ' , ,'])('gives the default for %j', (value) => {
      expect(parseAllowedMimeTypes(value)).toEqual([...DEFAULT_ALLOWED_MIME_TYPES]);
    });

    it('splits, trims and lower-cases a list', () => {
      expect(parseAllowedMimeTypes(' Image/* ,application/PDF,, ')).toEqual(['image/*', 'application/pdf']);
    });

    it('returns a copy of the default', () => {
      parseAllowedMimeTypes(undefined).push('text/html');
      expect(DEFAULT_ALLOWED_MIME_TYPES).not.toContain('text/html');
    });
  });

  describe('parseMaxFileSize', () => {
    it.each([undefined, '', '   ', 'abc', '0', '-1', '99999999999999999999'])('gives the default for %j', (value) => {
      expect(parseMaxFileSize(value)).toBe(DEFAULT_MAX_FILE_SIZE);
    });

    it('reads a number of bytes, with or without a trailing comment', () => {
      expect(parseMaxFileSize('1048576')).toBe(1048576);
      expect(parseMaxFileSize('10737418240  # 10GB in bytes')).toBe(10737418240);
    });

    // BUG (#783): the doc says a value that is not a positive whole number gives
    // the default, but parseInt keeps the leading digits: "100MB" means 100 bytes.
    // Remove `.failing` once fixed.
    it.failing.each(['100MB', '10GB', '1e9', '10.5'])('gives the default for %j', (value) => {
      expect(parseMaxFileSize(value)).toBe(DEFAULT_MAX_FILE_SIZE);
    });
  });

  describe('toUploadPolicy', () => {
    it('keeps well-shaped values', () => {
      expect(toUploadPolicy(10, ['image/*'])).toEqual({ maxFileSize: 10, allowedMimeTypes: ['image/*'] });
    });

    it.each([undefined, null, '100', 0, -5, NaN, Infinity, {}])('defaults the size for %p', (value) => {
      expect(toUploadPolicy(value, ['image/*']).maxFileSize).toBe(DEFAULT_MAX_FILE_SIZE);
    });

    it.each([undefined, null, 'image/*', 5, {}, [], [1, null, '', '  ']])('defaults the types for %p', (value) => {
      expect(toUploadPolicy(1, value).allowedMimeTypes).toEqual([...DEFAULT_ALLOWED_MIME_TYPES]);
    });

    it('drops only the wrong entries of a mixed list', () => {
      expect(toUploadPolicy(1, [1, 'text/csv', '']).allowedMimeTypes).toEqual(['text/csv']);
    });
  });
});
