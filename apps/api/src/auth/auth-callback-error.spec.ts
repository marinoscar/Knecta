import { ForbiddenException } from '@nestjs/common';
import { AuthController } from './auth.controller';

describe('a single sign-on callback that fails (#1443)', () => {
  const answered = (error: unknown): string => {
    const redirect = jest.fn();
    const controller = { logger: { error: jest.fn() }, configService: { get: () => 'https://app.example' } };
    (AuthController.prototype as any).handleOAuthError.call(controller, { redirect }, error);
    return decodeURIComponent(redirect.mock.calls[0][0]);
  };

  it('shows a sentence of our own, and for any other error a code', () => {
    expect(answered(new ForbiddenException('Email not authorized'))).toBe('https://app.example/auth/callback?error=Email not authorized');
    expect(answered(new Error('no answer from db.example.com:5432'))).toBe('https://app.example/auth/callback?error=authentication_failed');
  });
});
