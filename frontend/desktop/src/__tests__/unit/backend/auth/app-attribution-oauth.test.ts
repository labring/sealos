import { createHash } from 'crypto';
import { beginAnalyticsHandoff } from '@/services/backend/oauth2/analytics-cookie';

const mocks = vi.hoisted(() => ({
  db: {
    oAuthClient: { findUnique: vi.fn() },
    oAuthAuthorizationRequest: { findUnique: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    oAuthRefreshSession: { create: vi.fn(), update: vi.fn() },
    oAuthCodeRefreshToken: { findUnique: vi.fn(), update: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn()
  }
}));
vi.mock('@/services/backend/db/init', () => ({ globalPrisma: mocks.db }));
vi.mock('@/services/backend/auth', () => ({
  generateOAuth2AccessToken: vi.fn(() => 'access-token')
}));
import {
  decideCodeAuthorization,
  exchangeAuthorizationCode,
  refreshCodeToken
} from '@/services/backend/oauth2/authorization-code';

const uid = 'b7fa951a-1683-4a43-82f0-a6e1089f96ea';
const visitor = '41781e2d-cf00-4b7c-8712-25aa7e47f2bf';
const origin = 'https://usw-1.sealos.io';
const verifier = 'v'.repeat(43);
const browserSecret = 'browser-secret';
const cookie = Buffer.from(
  JSON.stringify({
    version: 1,
    realm: 'global',
    visitor_id: visitor,
    consent: {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied'
    }
  })
).toString('base64url');
const params = { client_id: 'sealos-io', state: 'state-test', analytics_consent: 'granted' };
let request: any;
describe('OAuth stays authoritative while optional metadata crosses the existing flow', () => {
  const previous = global.AppConfig;
  beforeEach(() => {
    vi.clearAllMocks();
    global.AppConfig = {
      desktop: {
        auth: {
          callbackURL: origin,
          jwt: { global: 'test-key' },
          oauth2idp: { enabled: true, authorizationCodeEnabled: true }
        }
      }
    } as any;
    request = {
      id: 'request-id',
      clientId: 'sealos-io',
      state: params.state,
      redirectUri: 'io.sealos.desktop:/callback',
      browserHash: createHash('sha256').update(browserSecret).digest('hex'),
      challenge: createHash('sha256').update(verifier).digest('base64url'),
      expiresAt: new Date(Date.now() + 600_000),
      status: 'PENDING',
      userUid: uid
    };
    mocks.db.$transaction.mockImplementation((run: any) => run(mocks.db));
    mocks.db.oAuthClient.findUnique.mockResolvedValue({
      clientId: 'sealos-io',
      clientType: 'PUBLIC',
      redirectUris: [request.redirectUri],
      allowedGrantTypes: ['authorization_code', 'refresh_token']
    });
    mocks.db.oAuthAuthorizationRequest.findUnique.mockImplementation(async () => request);
    mocks.db.oAuthAuthorizationRequest.updateMany.mockImplementation(async ({ data }: any) => {
      Object.assign(request, data);
      return { count: 1 };
    });
    mocks.db.user.findUnique.mockResolvedValue({
      uid,
      id: '1234',
      nickname: 'Alice',
      createdAt: new Date(Date.now() - 3 * 86_400_000)
    });
    mocks.db.oAuthRefreshSession.create.mockResolvedValue({});
    mocks.db.$queryRaw.mockResolvedValue([{ userUid: uid }]);
  });
  afterEach(() => {
    global.AppConfig = previous;
  });
  async function approve(metadata = true) {
    request.status = 'PENDING';
    return decideCodeAuthorization(
      request.id,
      browserSecret,
      uid,
      true,
      metadata
        ? {
            token: beginAnalyticsHandoff(params, request.id, cookie, origin),
            cookie
          }
        : undefined
    );
  }
  async function exchange(redirect: string, extra = {}) {
    const url = new URL(redirect);
    return exchangeAuthorizationCode({
      client_id: 'sealos-io',
      code: url.searchParams.get('code')!,
      redirect_uri: request.redirectUri,
      code_verifier: verifier,
      analytics_token: url.searchParams.get('analytics_token') || '',
      ...extra
    });
  }
  it('approves then consumes the original code, and attaches the same verified UID', async () => {
    const result = await approve();
    expect(result.analytics_context?.subject_id).toBe(uid);
    const response = await exchange(result.redirect_uri);
    expect(response.access_token).toBe('access-token');
    expect(response.analytics_context?.visitor_id).toBe(visitor);
    expect(response.analytics_context?.subject_id).toBe(uid);
    expect(request.status).toBe('CONSUMED');
    expect(mocks.db.oAuthRefreshSession.create).toHaveBeenCalledTimes(1);
  });
  it('returns first_use only for the first official authorization-code exchange', async () => {
    const result = await approve();
    const first = await exchange(result.redirect_uri);
    expect(first.first_use).toEqual({ account_age_days: 3 });
    expect(mocks.db.$queryRaw).toHaveBeenCalledTimes(1);

    mocks.db.$queryRaw.mockResolvedValue([]);
    const secondApproval = await approve();
    const second = await exchange(secondApproval.redirect_uri);
    expect(second).not.toHaveProperty('first_use');
    expect(mocks.db.$queryRaw).toHaveBeenCalledTimes(2);
  });
  it('keeps login successful when the optional first-use claim fails', async () => {
    mocks.db.$queryRaw.mockRejectedValue(new Error('analytics unavailable'));
    const result = await approve();
    const response = await exchange(result.redirect_uri);
    expect(response.access_token).toBe('access-token');
    expect(response).not.toHaveProperty('first_use');
  });
  it('does not claim first_use for third-party authorization-code clients', async () => {
    request.clientId = 'third-party-client';
    mocks.db.oAuthClient.findUnique.mockResolvedValue({
      clientId: request.clientId,
      clientType: 'PUBLIC',
      redirectUris: [request.redirectUri],
      allowedGrantTypes: ['authorization_code', 'refresh_token']
    });
    const result = await approve(false);
    const response = await exchange(result.redirect_uri, { client_id: request.clientId });
    expect(response.access_token).toBe('access-token');
    expect(response).not.toHaveProperty('first_use');
    expect(mocks.db.$queryRaw).not.toHaveBeenCalled();
  });
  it('returns first_use even when the App did not request analytics metadata', async () => {
    const result = await approve(false);
    const response = await exchange(result.redirect_uri);
    expect(response).not.toHaveProperty('analytics_context');
    expect(response.first_use).toEqual({ account_age_days: 3 });
  });
  it('does not return first_use on refresh or for a previously approved request', async () => {
    const result = await approve(false);
    const first = await exchange(result.redirect_uri);
    expect(first.first_use).toEqual({ account_age_days: 3 });

    request.status = 'APPROVED';
    mocks.db.$queryRaw.mockResolvedValue([]);
    const repeated = await exchange(result.redirect_uri);
    expect(repeated).not.toHaveProperty('first_use');

    mocks.db.oAuthCodeRefreshToken.findUnique.mockResolvedValue({
      hash: 'token-hash',
      consumedAt: null,
      sessionId: 'session-id',
      session: {
        clientId: 'sealos-io',
        userUid: uid,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000)
      }
    });
    mocks.db.oAuthCodeRefreshToken.update.mockResolvedValue({});
    mocks.db.oAuthRefreshSession.update.mockResolvedValue({});
    const refreshed = await refreshCodeToken({
      client_id: 'sealos-io',
      refresh_token: 'refresh-token'
    });
    expect(refreshed?.access_token).toBe('access-token');
    expect(refreshed).not.toHaveProperty('first_use');
  });
  it('atomically claims first_use once for concurrent successful exchanges', async () => {
    const firstApproval = await approve(false);
    const firstRequest = { ...request, status: 'APPROVED' };
    const secondApproval = await approve(false);
    const secondRequest = { ...request, status: 'APPROVED' };
    mocks.db.oAuthAuthorizationRequest.findUnique
      .mockResolvedValueOnce(firstRequest)
      .mockResolvedValueOnce(secondRequest);
    mocks.db.oAuthAuthorizationRequest.updateMany
      .mockImplementationOnce(async ({ data }: any) => {
        Object.assign(firstRequest, data);
        return { count: 1 };
      })
      .mockImplementationOnce(async ({ data }: any) => {
        Object.assign(secondRequest, data);
        return { count: 1 };
      });
    const claimed = new Set<string>();
    mocks.db.$queryRaw.mockImplementation(async () => {
      if (claimed.has(uid)) return [];
      claimed.add(uid);
      return [{ userUid: uid }];
    });
    const responses = await Promise.all([
      exchange(firstApproval.redirect_uri),
      exchange(secondApproval.redirect_uri)
    ]);
    expect(responses.filter((response) => response.first_use)).toHaveLength(1);
    expect(mocks.db.$queryRaw).toHaveBeenCalledTimes(2);
  });
  it('claims first_use once across both official clients for the same user', async () => {
    const globalApproval = await approve(false);
    expect((await exchange(globalApproval.redirect_uri)).first_use).toEqual({
      account_age_days: 3
    });

    request.clientId = 'sealox-desktop-bja';
    mocks.db.oAuthClient.findUnique.mockResolvedValue({
      clientId: request.clientId,
      clientType: 'PUBLIC',
      redirectUris: [request.redirectUri],
      allowedGrantTypes: ['authorization_code', 'refresh_token']
    });
    mocks.db.$queryRaw.mockResolvedValue([]);
    const chinaApproval = await approve(false);
    const china = await exchange(chinaApproval.redirect_uri, { client_id: request.clientId });
    expect(china).not.toHaveProperty('first_use');
    expect(mocks.db.$queryRaw).toHaveBeenCalledTimes(2);
  });
  it('does not claim first_use when a DesktopLoginRecord already exists', async () => {
    mocks.db.$queryRaw.mockResolvedValue([]);
    const result = await approve(false);
    const response = await exchange(result.redirect_uri);
    expect(response.access_token).toBe('access-token');
    expect(response).not.toHaveProperty('first_use');
  });
  it.each(['', 'tampered'])(
    'invalid/missing analytics receipt %s leaves login successful and unmatched',
    async (token) => {
      const result = await approve();
      const response = await exchange(result.redirect_uri, { analytics_token: token });
      expect(response.access_token).toBe('access-token');
      expect(response).not.toHaveProperty('analytics_context');
    }
  );
  it('old Apps continue logging in without requesting metadata', async () => {
    const result = await approve(false);
    expect(result).not.toHaveProperty('analytics_context');
    expect(new URL(result.redirect_uri).searchParams.has('analytics_token')).toBe(false);
    expect((await exchange(result.redirect_uri)).access_token).toBe('access-token');
  });
  it('denial never issues a receipt or browser link event context', async () => {
    const result = await decideCodeAuthorization(request.id, browserSecret, uid, false, {
      token: beginAnalyticsHandoff(params, request.id, cookie, origin),
      cookie
    });
    expect(new URL(result.redirect_uri).searchParams.get('error')).toBe('access_denied');
    expect(result).not.toHaveProperty('analytics_context');
    expect(new URL(result.redirect_uri).searchParams.has('analytics_token')).toBe(false);
  });
  it('metadata cannot bypass PKCE or revive an already consumed code', async () => {
    const result = await approve();
    await expect(
      exchange(result.redirect_uri, { code_verifier: 'x'.repeat(43) })
    ).rejects.toMatchObject({ error: 'invalid_grant' });
    await exchange(result.redirect_uri);
    await expect(exchange(result.redirect_uri)).rejects.toMatchObject({ error: 'invalid_grant' });
    expect(mocks.db.$queryRaw).toHaveBeenCalledTimes(1);
  });
  it('browser secret checks still apply before optional attribution is considered', async () => {
    await expect(
      decideCodeAuthorization(request.id, 'wrong-browser', uid, true, { cookie })
    ).rejects.toMatchObject({ error: 'invalid_grant' });
    expect(mocks.db.oAuthAuthorizationRequest.updateMany).not.toHaveBeenCalled();
  });
});
