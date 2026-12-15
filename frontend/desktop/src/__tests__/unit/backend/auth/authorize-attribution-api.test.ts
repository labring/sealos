import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerResponse } from 'http';
import { IncomingMessage } from 'http';
import { Socket } from 'net';
import type { NextApiRequest, NextApiResponse } from 'next';

const mocks = vi.hoisted(() => ({
  limit: vi.fn(),
  authorize: vi.fn(),
  handoff: vi.fn()
}));
vi.mock('@/services/backend/oauth2/authorization-code', () => ({
  beginCodeAuthorization: mocks.authorize,
  codeCookieName: (id: string) => `oauth_code_${id}`,
  codeOrigin: () => 'https://cloud.sealos.run'
}));
vi.mock('@/services/backend/oauth2/code-http', () => ({
  codeParameters: (query: unknown) => query,
  codeResponse: (_res: unknown, action: () => Promise<unknown>) => action().catch(() => undefined),
  limitCodeHttp: mocks.limit,
  codeRequestCookie: (req: NextApiRequest, name: string) => req.cookies?.[name]
}));
vi.mock('@/services/backend/oauth2/analytics-cookie', () => ({
  analyticsCookieHeader: (_id: string, token: string) => `analytics=${token}; HttpOnly`,
  beginAnalyticsHandoff: mocks.handoff
}));

import handler from '@/pages/api/auth/oauth2/code/authorize';
import {
  LANDING_PENDING_COOKIE,
  clearLandingPendingCookie
} from '@/services/backend/oauth2/analytics-landing';

describe('authorization-code attribution API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.limit.mockResolvedValue(undefined);
    mocks.authorize.mockResolvedValue({ requestId: 'request-id', browserSecret: 'browser-secret' });
    mocks.handoff.mockReturnValue('request-token');
  });

  it('consumes the pending landing Cookie before returning the authorization page', async () => {
    const req = {
      method: 'GET',
      query: {},
      headers: {},
      cookies: { [LANDING_PENDING_COOKIE]: 'pending-cookie' }
    } as unknown as NextApiRequest;
    const res = new ServerResponse(new IncomingMessage(new Socket())) as unknown as NextApiResponse;
    res.redirect = vi.fn().mockReturnValue(res) as any;
    await handler(req, res);
    expect(mocks.handoff).toHaveBeenCalledWith(
      {},
      'request-id',
      undefined,
      'https://cloud.sealos.run',
      'pending-cookie'
    );
    const cookies = res.getHeader('Set-Cookie') as string[];
    expect(cookies[0]).toBe(clearLandingPendingCookie());
    expect(cookies).toContain('analytics=request-token; HttpOnly');
  });

  it('expires the pending Cookie even when authorization fails', async () => {
    mocks.limit.mockRejectedValue(new Error('unavailable'));
    const req = {
      method: 'GET',
      query: {},
      headers: {},
      cookies: { [LANDING_PENDING_COOKIE]: 'pending-cookie' }
    } as unknown as NextApiRequest;
    const res = new ServerResponse(new IncomingMessage(new Socket())) as unknown as NextApiResponse;
    res.status = vi.fn().mockReturnValue(res) as any;
    res.json = vi.fn().mockReturnValue(res) as any;
    res.end = vi.fn().mockReturnValue(res) as any;
    await handler(req, res);
    expect(res.getHeader('Set-Cookie')).toEqual([clearLandingPendingCookie()]);
  });
});
