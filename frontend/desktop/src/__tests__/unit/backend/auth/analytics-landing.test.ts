import { ServerResponse } from 'http';
import { IncomingMessage } from 'http';
import { Socket } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/pages/api/platform/getCloudConfig', () => ({ getCloudConfig: vi.fn() }));

import {
  LANDING_PENDING_COOKIE,
  LANDING_SEEN_COOKIE,
  clearLandingPendingCookie,
  pendingLandingSource,
  prepareLandingAttribution
} from '@/services/backend/oauth2/analytics-landing';
import {
  approveAnalyticsHandoff,
  beginAnalyticsHandoff,
  redeemAnalyticsHandoff
} from '@/services/backend/oauth2/analytics-cookie';

const visitor = '41781e2d-cf00-4b7c-8712-25aa7e47f2bf';
const subject = 'b7fa951a-1683-4a43-82f0-a6e1089f96ea';
const origin = 'https://cloud.sealos.run';
const acquisition = Buffer.from(
  JSON.stringify({
    version: 1,
    realm: 'china',
    visitor_id: visitor,
    consent: {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied'
    },
    source: { source: 'google', medium: 'organic', campaign: 'first-touch' }
  })
).toString('base64url');

function request(
  url: string,
  cookies: Record<string, string> = {},
  host = 'cloud.sealos.run',
  protocol = 'https'
) {
  const req = Object.assign(new IncomingMessage(new Socket()), {
    url,
    cookies,
    headers: { host, 'x-forwarded-proto': protocol }
  });
  req.headers.cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  const res = new ServerResponse(req);
  return { req, res };
}

function responseCookies(res: ServerResponse): string[] {
  const values = res.getHeader('Set-Cookie');
  return Array.isArray(values) ? values.map(String) : values ? [String(values)] : [];
}

function cookieValue(res: ServerResponse, name: string): string | undefined {
  const prefix = `${name}=`;
  const value = responseCookies(res)
    .find((cookie) => cookie.startsWith(prefix))
    ?.slice(prefix.length)
    .split(';')[0];
  return value || undefined;
}

describe('server-bound landing attribution', () => {
  const previous = global.AppConfig;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T06:00:00Z'));
    global.AppConfig = { desktop: { auth: { jwt: { global: 'landing-test-secret' } } } } as any;
  });
  afterEach(() => {
    global.AppConfig = previous;
    vi.useRealTimers();
  });

  it('binds only sanitized supplemental fields to the first-touch visitor and cleans the URL', async () => {
    const { req, res } = request(
      '/signin?invite=ABCD2345&utm_source=zhihu&utm_medium=social&utm_content=deepseek-guide&utm_term=deepseek&landing_page=%2Fblog%2Fdeepseek-guide&msclkid=not-stored',
      { sealos_acquisition_v1: acquisition }
    );
    const result = await prepareLandingAttribution(req, res);
    expect(result.redirect).toBe('/signin?invite=ABCD2345');
    expect(result.semData).toEqual({
      version: 1,
      channel: 'google',
      additionalInfo: {
        searchEngine: 'organic',
        campaign: 'first-touch',
        utm_content: 'deepseek-guide',
        utm_term: 'deepseek',
        semKeyword: 'deepseek',
        landing_page: '/blog/deepseek-guide'
      }
    });
    const pending = cookieValue(res, LANDING_PENDING_COOKIE)!;
    expect(
      responseCookies(res).find((cookie) => cookie.startsWith(`${LANDING_PENDING_COOKIE}=`))
    ).toContain('HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600');
    expect(responseCookies(res).join(' ')).not.toContain('Domain=');
    expect(responseCookies(res).join(' ')).not.toContain('not-stored');
    expect(cookieValue(res, LANDING_SEEN_COOKIE)).toBeDefined();

    const context = {
      version: 1 as const,
      realm: 'china' as const,
      visitor_id: visitor,
      consent: {
        analytics_storage: 'granted' as const,
        ad_storage: 'denied' as const,
        ad_user_data: 'denied' as const,
        ad_personalization: 'denied' as const
      },
      source: { source: 'google', medium: 'organic', campaign: 'first-touch' }
    };
    expect(pendingLandingSource(pending, origin, context)).toEqual({
      source: 'google',
      medium: 'organic',
      campaign: 'first-touch',
      utm_content: 'deepseek-guide',
      utm_term: 'deepseek',
      landing_page: '/blog/deepseek-guide'
    });
    const requestToken = beginAnalyticsHandoff(
      {
        client_id: 'sealox-desktop-bja',
        state: 'state',
        analytics_consent: 'granted',
        analytics_installation_id: `install-${'a'.repeat(32)}`
      },
      'request-id',
      acquisition,
      origin,
      pending
    )!;
    const approved = approveAnalyticsHandoff(
      requestToken,
      { id: 'request-id', clientId: 'sealox-desktop-bja', state: 'state' },
      subject,
      acquisition,
      origin
    )!;
    expect(
      redeemAnalyticsHandoff(
        approved.token,
        {
          id: 'request-id',
          clientId: 'sealox-desktop-bja',
          state: 'state'
        },
        subject,
        origin
      )?.source
    ).toEqual({
      source: 'google',
      medium: 'organic',
      campaign: 'first-touch',
      utm_content: 'deepseek-guide',
      utm_term: 'deepseek',
      landing_page: '/blog/deepseek-guide'
    });
  });

  it('preserves an existing pending journey across parameter-free navigation', async () => {
    const first = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', {
      sealos_acquisition_v1: acquisition
    });
    await prepareLandingAttribution(first.req, first.res);
    const pending = cookieValue(first.res, LANDING_PENDING_COOKIE)!;
    const second = request('/oauth2/code?request_id=abc', {
      sealos_acquisition_v1: acquisition,
      [LANDING_PENDING_COOKIE]: pending
    });
    const result = await prepareLandingAttribution(second.req, second.res);
    expect(result.semData?.additionalInfo.utm_content).toBe('guide');
    expect(responseCookies(second.res)).not.toContain(clearLandingPendingCookie());
  });

  it('does not renew or replace a consumed journey when the landing URL is replayed', async () => {
    const first = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', {
      sealos_acquisition_v1: acquisition
    });
    await prepareLandingAttribution(first.req, first.res);
    const cookies = {
      sealos_acquisition_v1: acquisition,
      [LANDING_SEEN_COOKIE]: cookieValue(first.res, LANDING_SEEN_COOKIE)!
    };
    const replay = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', cookies);
    const result = await prepareLandingAttribution(replay.req, replay.res);
    expect(result.redirect).toBe('/signin');
    expect(result.semData?.additionalInfo.utm_content).toBeUndefined();
    expect(cookieValue(replay.res, LANDING_PENDING_COOKIE)).toBeUndefined();
  });

  it('rejects tampered, expired, and cross-visitor pending cookies', async () => {
    const first = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', {
      sealos_acquisition_v1: acquisition
    });
    await prepareLandingAttribution(first.req, first.res);
    const pending = cookieValue(first.res, LANDING_PENDING_COOKIE)!;
    const tampered = request('/oauth2/code', {
      sealos_acquisition_v1: acquisition,
      [LANDING_PENDING_COOKIE]: `${pending.slice(0, -1)}${pending.endsWith('a') ? 'b' : 'a'}`
    });
    expect(
      (await prepareLandingAttribution(tampered.req, tampered.res)).semData?.additionalInfo
    ).not.toHaveProperty('utm_content');
    expect(responseCookies(tampered.res)).toContain(clearLandingPendingCookie());

    vi.advanceTimersByTime(601_000);
    const expired = request('/oauth2/code', {
      sealos_acquisition_v1: acquisition,
      [LANDING_PENDING_COOKIE]: pending
    });
    expect(
      (await prepareLandingAttribution(expired.req, expired.res)).semData?.additionalInfo
    ).not.toHaveProperty('utm_content');
    expect(responseCookies(expired.res)).toContain(clearLandingPendingCookie());

    const other = Buffer.from(
      JSON.stringify({
        version: 1,
        realm: 'china',
        visitor_id: subject,
        consent: {
          analytics_storage: 'granted',
          ad_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied'
        }
      })
    ).toString('base64url');
    const crossVisitor = request('/oauth2/code', {
      sealos_acquisition_v1: other,
      [LANDING_PENDING_COOKIE]: pending
    });
    expect(
      (await prepareLandingAttribution(crossVisitor.req, crossVisitor.res)).semData
    ).toBeUndefined();
  });

  it.each([
    ['cloud.sealos.run.attacker.test', 'https'],
    ['tenant.bja.sealos.run', 'https'],
    ['cloud.sealos.run', 'http']
  ])('rejects an untrusted host/protocol %s %s', async (host, protocol) => {
    const value = request(
      '/signin?utm_content=guide&landing_page=%2Fblog%2Fguide',
      {
        sealos_acquisition_v1: acquisition
      },
      host,
      protocol
    );
    const result = await prepareLandingAttribution(value.req, value.res);
    expect(result.semData).toBeUndefined();
    expect(cookieValue(value.res, LANDING_PENDING_COOKIE)).toBeUndefined();
  });

  it.each(['denied', 'unspecified'])(
    'clears pending attribution and removes client-readable UTM values when consent is %s',
    async (analyticsStorage) => {
      const first = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', {
        sealos_acquisition_v1: acquisition
      });
      await prepareLandingAttribution(first.req, first.res);
      const pending = cookieValue(first.res, LANDING_PENDING_COOKIE)!;
      const restricted = request(
        '/signin?invite=ABCD2345&utm_content=guide&landing_page=%2Fblog%2Fguide',
        {
          sealos_acquisition_v1: Buffer.from(
            JSON.stringify({
              version: 1,
              realm: 'china',
              visitor_id: visitor,
              consent: {
                analytics_storage: analyticsStorage,
                ad_storage: 'denied',
                ad_user_data: 'denied',
                ad_personalization: 'denied'
              }
            })
          ).toString('base64url'),
          [LANDING_PENDING_COOKIE]: pending
        }
      );
      expect(await prepareLandingAttribution(restricted.req, restricted.res)).toEqual({
        redirect: '/signin?invite=ABCD2345'
      });
      expect(responseCookies(restricted.res)).toContain(clearLandingPendingCookie());

      const parameterFree = request('/signin', restricted.req.cookies);
      expect(await prepareLandingAttribution(parameterFree.req, parameterFree.res)).toEqual({});
      expect(responseCookies(parameterFree.res)).toContain(clearLandingPendingCookie());
    }
  );

  it('requires analytics consent and rejects duplicate or cookie-tossed pending values', async () => {
    const first = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', {
      sealos_acquisition_v1: acquisition
    });
    await prepareLandingAttribution(first.req, first.res);
    const pending = cookieValue(first.res, LANDING_PENDING_COOKIE)!;
    const duplicate = request('/oauth2/code', {
      sealos_acquisition_v1: acquisition,
      [LANDING_PENDING_COOKIE]: pending
    });
    duplicate.req.headers.cookie += `; ${LANDING_PENDING_COOKIE}=attacker`;
    const result = await prepareLandingAttribution(duplicate.req, duplicate.res);
    expect(result.semData?.additionalInfo.utm_content).toBeUndefined();
    expect(responseCookies(duplicate.res)).toContain(clearLandingPendingCookie());
  });

  it('drops PII, URLs, duplicate parameters, and unsafe landing paths', async () => {
    for (const query of [
      'utm_content=user%40example.com&utm_term=138-1234-5678&landing_page=%2Fblog%25250Asecret',
      'utm_content=first&utm_content=second',
      'utm_content=https%3A%2F%2Fevil.test%2Fprivate'
    ]) {
      const value = request(`/signin?${query}`, { sealos_acquisition_v1: acquisition });
      const result = await prepareLandingAttribution(value.req, value.res);
      expect(result.redirect).toBe('/signin');
      expect(result.semData?.additionalInfo.utm_content).toBeUndefined();
      expect(result.semData?.additionalInfo.utm_term).toBeUndefined();
      expect(result.semData?.additionalInfo.landing_page).toBeUndefined();
      expect(cookieValue(value.res, LANDING_PENDING_COOKIE)).toBeUndefined();
    }
  });

  it('fails closed without a non-default signing secret', async () => {
    global.AppConfig.desktop.auth.jwt.global = '123456789';
    const value = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', {
      sealos_acquisition_v1: acquisition
    });
    const result = await prepareLandingAttribution(value.req, value.res);
    expect(result.redirect).toBe('/signin');
    expect(cookieValue(value.res, LANDING_PENDING_COOKIE)).toBeUndefined();
  });
  it('keeps direct campaign registration attribution when no acquisition Cookie exists', async () => {
    const value = request(
      '/signin?utm_source=zhihu&utm_medium=social&utm_content=zeabur-alt-20261207&landing_page=%2Fblog%2F2026-12-07-release'
    );
    const result = await prepareLandingAttribution(value.req, value.res);
    expect(result.redirect).toBeUndefined();
    expect(result.semData).toEqual({
      version: 1,
      channel: 'zhihu',
      additionalInfo: {
        searchEngine: 'social',
        utm_content: 'zeabur-alt-20261207',
        landing_page: '/blog/2026-12-07-release'
      }
    });
    expect(cookieValue(value.res, LANDING_PENDING_COOKIE)).toBeUndefined();
  });
  it('keeps natural-search source and landing page through SSR and registration SEM', async () => {
    const organicCookie = Buffer.from(
      JSON.stringify({
        version: 1,
        realm: 'china',
        visitor_id: visitor,
        consent: {
          analytics_storage: 'granted',
          ad_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied'
        },
        source: { source: 'www.google.com', medium: 'organic' }
      })
    ).toString('base64url');
    const direct = request(
      '/signin?utm_source=www.google.com&utm_medium=organic&utm_content=guide&landing_page=%2Fblog%2Fguide'
    );
    expect((await prepareLandingAttribution(direct.req, direct.res)).semData).toMatchObject({
      channel: 'www.google.com',
      additionalInfo: { searchEngine: 'organic', landing_page: '/blog/guide' }
    });
    const withCookie = request('/signin?utm_content=guide&landing_page=%2Fblog%2Fguide', {
      sealos_acquisition_v1: organicCookie
    });
    const result = await prepareLandingAttribution(withCookie.req, withCookie.res);
    expect(result.semData).toMatchObject({
      channel: 'www.google.com',
      additionalInfo: { searchEngine: 'organic', landing_page: '/blog/guide' }
    });
    expect(cookieValue(withCookie.res, LANDING_PENDING_COOKIE)).toBeDefined();
  });
});
