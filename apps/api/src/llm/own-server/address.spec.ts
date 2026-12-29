import { isRefusedAddress, readBaseUrl } from './address';

describe('the address of a model server of one\'s own (#1389)', () => {
  it.each([
    'http://169.254.169.254/v1',
    'http://169.254.0.1',
    'http://2852039166/v1', // one decimal number
    'http://0xa9fea9fe/v1', // hexadecimal
    'http://0251.0376.0251.0376/v1', // octal
    'http://169.254.43518/v1', // three parts
    'http://169.254.169.254./v1',
    'http://[fe80::1]/v1',
    'http://[febf::1]/v1',
    'http://[::ffff:169.254.169.254]/v1',
    'http://[::ffff:a9fe:a9fe]/v1',
    'http://[0:0:0:0:0:ffff:a9fe:a9fe]/v1',
    'http://[::169.254.169.254]/v1',
    'http://[64:ff9b::a9fe:a9fe]/v1',
    'http://[2002:a9fe:a9fe::1]/v1',
    'http://[fd00:ec2::254]/v1',
  ])('refuses %s', (address) => {
    expect(readBaseUrl(address)).toEqual({ problem: 'link_local' });
  });

  it.each([
    ['http://10.0.0.5:8000/v1/', 'http://10.0.0.5:8000/v1'],
    ['http://192.168.1.20/v1', 'http://192.168.1.20/v1'],
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080'],
    ['http://[fd12:3456::1]:8000/v1', 'http://[fd12:3456::1]:8000/v1'],
    ['  https://Models.Example.Internal/v1//  ', 'https://models.example.internal/v1'],
  ])('takes %s', (address, baseUrl) => {
    expect(readBaseUrl(address)).toEqual({ baseUrl });
  });

  it.each([
    ['models.example.internal/v1', 'not_a_url'],
    ['ftp://models.example.internal', 'not_http'],
    ['file:///etc/passwd', 'not_http'],
    ['https://user@models.example.internal/v1', 'has_credentials'],
    [Object.assign(new URL('https://models.example.internal/v1'), { password: 'example' }).href, 'has_credentials'],
    ['https://models.example.internal/v1?key=1', 'has_query'],
    ['https://models.example.internal/v1?', 'has_query'],
    ['https://models.example.internal/v1#a', 'has_query'],
  ])('refuses %s', (address, problem) => {
    expect(readBaseUrl(address)).toEqual({ problem });
  });

  it('knows addresses with a zone, and leaves names to the lookup', () => {
    expect(isRefusedAddress('fe80::1%eth0')).toBe(true);
    expect(isRefusedAddress('models.example.internal')).toBe(false);
  });
});
