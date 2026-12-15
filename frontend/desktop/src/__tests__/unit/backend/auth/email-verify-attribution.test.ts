import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getGlobalToken: vi.fn()
}));
vi.mock('@/services/backend/middleware/error', () => ({
  ErrorHandler: (handler: unknown) => handler
}));
vi.mock('@/services/backend/middleware/version', () => ({
  enVersionMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next()
}));
vi.mock('@/services/enable', () => ({ enableEmailSms: vi.fn(() => true) }));
vi.mock('@/services/backend/middleware/sms', () => ({
  filterEmailVerifyParams: vi.fn(),
  verifyCodeGuard: vi.fn()
}));
vi.mock('@/services/backend/svc/access', () => ({ getGlobalTokenSvc: mocks.getGlobalToken }));
vi.mock('@/services/backend/svc/bindProvider', () => ({ bindEmailSvc: vi.fn() }));

import handler from '@/pages/api/auth/email/verify';
import { filterEmailVerifyParams, verifyCodeGuard } from '@/services/backend/middleware/sms';

describe('email verification registration attribution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getGlobalToken.mockImplementation((_context: unknown) => () => undefined);
    vi.mocked(filterEmailVerifyParams).mockImplementation(async (_req, _res, next: any) => {
      await next({
        email: 'alice@example.com',
        code: '123456',
        challengeId: 'challenge-id',
        semData: { channel: 'zhihu', additionalInfo: { utm_content: 'guide' } }
      });
    });
    vi.mocked(verifyCodeGuard).mockImplementation(
      ((_email: unknown, _code: unknown, _type: unknown, _challenge: unknown) =>
        (_res: unknown, next: () => void) =>
          next()) as any
    );
  });

  it('passes persisted SEM metadata into account creation', async () => {
    await handler({} as any, {} as any);
    expect(mocks.getGlobalToken).toHaveBeenCalledWith({
      avatar_url: '',
      providerId: 'alice@example.com',
      name: 'alice@example.com',
      providerType: 'EMAIL',
      semData: { channel: 'zhihu', additionalInfo: { utm_content: 'guide' } }
    });
  });
});
