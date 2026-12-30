import { ConfigService } from '@nestjs/config';
import { GetObjectCommand, HeadObjectCommand, NotFound, S3Client } from '@aws-sdk/client-s3';
import { S3StorageProvider } from './s3-storage.provider';

describe('S3StorageProvider getSize and readHead (#783)', () => {
  let send: jest.SpyInstance;
  let provider: S3StorageProvider;

  beforeEach(() => {
    send = jest.spyOn(S3Client.prototype, 'send');
    // No bucket configured: the constructor then makes no request of its own.
    provider = new S3StorageProvider({ get: jest.fn() } as unknown as ConfigService);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('getSize', () => {
    it('returns the content length from HeadObject', async () => {
      send.mockResolvedValue({ ContentLength: 42 } as never);
      await expect(provider.getSize('uploads/a.csv')).resolves.toBe(42);
      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(HeadObjectCommand);
      expect(command.input.Key).toBe('uploads/a.csv');
    });

    it('returns 0 for an empty object and null when no length is given', async () => {
      send.mockResolvedValueOnce({ ContentLength: 0 } as never).mockResolvedValueOnce({} as never);
      await expect(provider.getSize('k')).resolves.toBe(0);
      await expect(provider.getSize('k')).resolves.toBeNull();
    });

    it('returns null for a missing object', async () => {
      send.mockRejectedValueOnce(new NotFound({ message: 'nf', $metadata: {} }) as never);
      send.mockRejectedValueOnce(Object.assign(new Error('nf'), { name: 'NotFound' }) as never);
      await expect(provider.getSize('k')).resolves.toBeNull();
      await expect(provider.getSize('k')).resolves.toBeNull();
    });

    it('rethrows any other error', async () => {
      send.mockRejectedValue(new Error('access denied') as never);
      await expect(provider.getSize('k')).rejects.toThrow('access denied');
    });
  });

  describe('readHead', () => {
    it('reads a range and returns a buffer', async () => {
      send.mockResolvedValue({ Body: { transformToByteArray: async () => Uint8Array.from([1, 2, 3]) } } as never);
      await expect(provider.readHead('k', 8192)).resolves.toEqual(Buffer.from([1, 2, 3]));
      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(GetObjectCommand);
      expect(command.input.Range).toBe('bytes=0-8191');
    });

    it('asks storage nothing for a length of 0', async () => {
      await expect(provider.readHead('k', 0)).resolves.toHaveLength(0);
      expect(send).not.toHaveBeenCalled();
    });

    it('throws when there is no body or the request fails', async () => {
      send.mockResolvedValueOnce({} as never).mockRejectedValueOnce(new Error('boom') as never);
      await expect(provider.readHead('k', 10)).rejects.toThrow('No body');
      await expect(provider.readHead('k', 10)).rejects.toThrow('boom');
    });
  });
});

describe('S3StorageProvider getSignedUploadUrl (#1476)', () => {
  afterEach(() => jest.restoreAllMocks());

  // Signing is local: no request is made to build the URL.
  it('signs no checksum into a part upload URL', async () => {
    // Keeps the bucket check of the constructor off the network.
    jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    const config: Record<string, string> = {
      'storage.s3.bucket': 'test-bucket',
      'storage.s3.accessKeyId': 'test-key',
      'storage.s3.secretAccessKey': 'test-secret',
    };
    const provider = new S3StorageProvider({ get: (key: string) => config[key] } as unknown as ConfigService);

    const url = new URL(await provider.getSignedUploadUrl('uploads/a.csv', 'upload-1', 1));

    expect(url.searchParams.get('partNumber')).toBe('1');
    expect(url.searchParams.get('uploadId')).toBe('upload-1');
    expect([...url.searchParams.keys()].filter((name) => name.includes('checksum'))).toEqual([]);
  });
});
