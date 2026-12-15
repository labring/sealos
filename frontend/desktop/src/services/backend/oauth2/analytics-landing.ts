import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { ServerResponse } from 'http';
import { z } from 'zod';
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  AcquisitionSchema,
  ACQUISITION_COOKIE,
  readAcquisitionCookie,
  registrationSourceFromParams,
  type Acquisition
} from '@/schema/app-attribution';
import type { SemData } from '@/types/sem';
import { getCloudConfig } from '@/pages/api/platform/getCloudConfig';

export const LANDING_PENDING_COOKIE = '__Host-sealos_app_attr_pending_v1';
export const LANDING_SEEN_COOKIE = '__Host-sealos_app_attr_seen_v1';
const QUERY_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'landing_page',
  'msclkid'
] as const;
const cleanQuery = (url: URL) => {
  const clean = new URL(url.toString());
  for (const queryKey of QUERY_KEYS) clean.searchParams.delete(queryKey);
  return `${clean.pathname}${clean.search}`;
};
const chinaHosts = new Set([
  'cloud.sealos.run',
  'hzh.sealos.run',
  'bja.sealos.run',
  'gzg.sealos.run',
  'sgp.sealos.run'
]);
const sourceSchema = AcquisitionSchema.shape.source.unwrap();
const pendingSchema = z.object({
  version: z.literal(1),
  visitor_id: z.string().uuid(),
  realm: z.enum(['china', 'global']),
  issued_at: z.number().int().nonnegative(),
  expires_at: z.number().int().positive(),
  nonce: z.string().regex(/^[a-f0-9]{32}$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  source: sourceSchema
});
const seenSchema = z.object({
  visitor_id: z.string().uuid(),
  realm: z.enum(['china', 'global']),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  nonce: z.string().regex(/^[a-f0-9]{32}$/)
});
const consentSchema = z.object({
  realm: z.enum(['china', 'global']),
  consent: z.object({ analytics_storage: z.enum(['granted', 'denied', 'unspecified']) })
});
type LandingSource = NonNullable<Acquisition['source']>;
type LandingPending = z.infer<typeof pendingSchema>;
type LandingRequest = {
  headers: NextApiRequest['headers'];
  cookies: NextApiRequest['cookies'];
  url?: string;
  socket?: NextApiRequest['socket'];
};
type LandingResponse = Pick<ServerResponse, 'getHeader' | 'setHeader'>;

function officialRealm(hostname: string): Acquisition['realm'] | undefined {
  if (chinaHosts.has(hostname)) return 'china';
  if (hostname === 'usw-1.sealos.io') return 'global';
  return;
}

function officialUrl(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    Boolean(officialRealm(url.hostname))
  );
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decode(raw: string | undefined): unknown {
  if (!raw || raw.length > 2400 || !/^[A-Za-z0-9_-]+$/.test(raw)) return;
  try {
    const bytes = Buffer.from(raw, 'base64url');
    if (bytes.length > 1800 || bytes.toString('base64url') !== raw) return;
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return;
  }
}

const canonicalSource = (source: LandingSource): LandingSource =>
  Object.fromEntries(Object.entries(source).sort(([left], [right]) => left.localeCompare(right)));
const fingerprint = (visitorId: string, realm: Acquisition['realm'], source: LandingSource) =>
  createHash('sha256')
    .update(JSON.stringify([visitorId, realm, canonicalSource(source)]))
    .digest('hex');
const key = () => {
  const secret = global.AppConfig?.desktop.auth.jwt.global;
  return secret && secret !== '123456789'
    ? createHmac('sha256', secret).update('sealos:app-attribution-landing:v1').digest()
    : undefined;
};
const sign = (payload: LandingPending) => {
  const secret = key();
  if (!secret) return;
  const body = encode(payload);
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
};
const verify = (raw: string | undefined): LandingPending | undefined => {
  const secret = key();
  if (!secret || !raw || raw.length > 2400) return;
  const [body, signature, extra] = raw.split('.');
  if (!body || !signature || extra !== undefined || !/^[A-Za-z0-9_-]+$/.test(signature)) return;
  if (Buffer.from(signature, 'base64url').toString('base64url') !== signature) return;
  const expected = createHmac('sha256', secret).update(body).digest();
  const received = Buffer.from(signature, 'base64url');
  if (received.length !== expected.length || !timingSafeEqual(expected, received)) return;
  const parsed = pendingSchema.safeParse(decode(body));
  if (!parsed.success) return;
  const now = Math.floor(Date.now() / 1000);
  if (
    parsed.data.expires_at <= now ||
    parsed.data.issued_at > now ||
    parsed.data.expires_at - parsed.data.issued_at !== 600
  )
    return;
  return parsed.data;
};
const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
export const clearLandingPendingCookie = () => cookie(LANDING_PENDING_COOKIE, '', 0);

function appendCookie(res: LandingResponse, value: string) {
  const existing = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [
    ...(Array.isArray(existing) ? existing : existing ? [String(existing)] : []),
    value
  ]);
}

function requestCookie(req: LandingRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return req.cookies?.[name];
  const matches = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  return matches.length === 1 ? req.cookies?.[name] : undefined;
}

function hasRequestCookie(req: LandingRequest, name: string): boolean {
  const header = req.headers.cookie;
  return typeof header === 'string'
    ? header.split(';').some((part) => part.trim().startsWith(`${name}=`))
    : Boolean(req.cookies?.[name]);
}

function supplemental(source: LandingSource): LandingSource {
  return {
    ...(source.utm_content ? { utm_content: source.utm_content } : {}),
    ...(source.utm_term ? { utm_term: source.utm_term } : {}),
    ...(source.landing_page ? { landing_page: source.landing_page } : {})
  };
}

const semData = (source: LandingSource): SemData => ({
  version: 1,
  channel: source.source || source.medium || source.campaign || 'direct',
  additionalInfo: {
    ...(source.medium ? { searchEngine: source.medium } : {}),
    ...(source.campaign ? { campaign: source.campaign } : {}),
    ...(source.utm_content ? { utm_content: source.utm_content } : {}),
    ...(source.utm_term ? { semKeyword: source.utm_term, utm_term: source.utm_term } : {}),
    ...(source.landing_page ? { landing_page: source.landing_page } : {})
  }
});

function samePending(
  pending: LandingPending | undefined,
  visitorId: string,
  realm: Acquisition['realm'],
  source: LandingSource
): pending is LandingPending {
  return Boolean(
    pending &&
      pending.visitor_id === visitorId &&
      pending.realm === realm &&
      pending.fingerprint === fingerprint(visitorId, realm, source)
  );
}

export async function prepareLandingAttribution(
  req: LandingRequest,
  res: LandingResponse
): Promise<{ semData?: SemData; redirect?: string }> {
  try {
    if (!global.AppConfig) await getCloudConfig();
    const hostname = req.headers.host?.split(':')[0] || '';
    const realm = officialRealm(hostname);
    const forwardedProtocol = req.headers['x-forwarded-proto'];
    const secure = Array.isArray(forwardedProtocol)
      ? forwardedProtocol[0]?.split(',')[0].trim() === 'https'
      : forwardedProtocol?.split(',')[0].trim() === 'https' ||
        Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    const acquisition = realm
      ? readAcquisitionCookie(requestCookie(req, ACQUISITION_COOKIE), realm)
      : undefined;
    const url = new URL(req.url || '/', `https://${hostname}`);
    if (!realm || !secure || !officialUrl(url)) {
      if (hasRequestCookie(req, LANDING_PENDING_COOKIE))
        appendCookie(res, clearLandingPendingCookie());
      return {};
    }
    const consent = consentSchema.safeParse(decode(requestCookie(req, ACQUISITION_COOKIE)));
    const consentRestricted = Boolean(
      realm &&
        consent.success &&
        consent.data.realm === realm &&
        consent.data.consent.analytics_storage !== 'granted'
    );
    if (consentRestricted) {
      if (hasRequestCookie(req, LANDING_PENDING_COOKIE))
        appendCookie(res, clearLandingPendingCookie());
      return QUERY_KEYS.some((queryKey) => url.searchParams.has(queryKey))
        ? { redirect: cleanQuery(url) }
        : {};
    }
    if (!acquisition) {
      if (hasRequestCookie(req, LANDING_PENDING_COOKIE))
        appendCookie(res, clearLandingPendingCookie());
      const queried = registrationSourceFromParams(Object.fromEntries(url.searchParams));
      return queried ? { semData: semData(queried) } : {};
    }
    const now = Math.floor(Date.now() / 1000);
    const pending = verify(requestCookie(req, LANDING_PENDING_COOKIE));
    const pendingSource = pending ? { ...acquisition.source, ...pending.source } : undefined;
    const validPending = Boolean(
      pendingSource && samePending(pending, acquisition.visitor_id, realm, pendingSource)
    );
    const hasQuery = QUERY_KEYS.some((queryKey) => url.searchParams.has(queryKey));
    let source = validPending ? pendingSource : acquisition.source;
    let redirect: string | undefined;

    if (hasQuery) {
      const duplicate = QUERY_KEYS.some((queryKey) => url.searchParams.getAll(queryKey).length > 1);
      const queried = duplicate
        ? undefined
        : registrationSourceFromParams(Object.fromEntries(url.searchParams));
      const landingSource: LandingSource = queried
        ? { ...queried, ...acquisition.source, ...supplemental(queried) }
        : acquisition.source || {};
      const landingFingerprint = fingerprint(acquisition.visitor_id, realm, landingSource || {});
      const seen = seenSchema.safeParse(decode(requestCookie(req, LANDING_SEEN_COOKIE)));
      const replayed = Boolean(
        seen.success &&
          seen.data.visitor_id === acquisition.visitor_id &&
          seen.data.realm === realm &&
          seen.data.fingerprint === landingFingerprint
      );
      if (queried && !replayed && Object.keys(supplemental(landingSource)).length) {
        const payload: LandingPending = {
          version: 1,
          visitor_id: acquisition.visitor_id,
          realm,
          issued_at: now,
          expires_at: now + 600,
          nonce: randomBytes(16).toString('hex'),
          fingerprint: landingFingerprint,
          source: supplemental(landingSource)
        };
        const signed = sign(payload);
        if (signed) {
          source = landingSource;
          appendCookie(res, cookie(LANDING_PENDING_COOKIE, signed, 600));
          appendCookie(
            res,
            cookie(
              LANDING_SEEN_COOKIE,
              encode({
                visitor_id: acquisition.visitor_id,
                realm,
                fingerprint: landingFingerprint,
                nonce: payload.nonce
              }),
              2_592_000
            )
          );
        }
      }
      redirect = cleanQuery(url);
    }
    if (!validPending && hasRequestCookie(req, LANDING_PENDING_COOKIE))
      appendCookie(res, clearLandingPendingCookie());
    return {
      ...(source ? { semData: semData(source) } : {}),
      ...(redirect ? { redirect } : {})
    };
  } catch {
    return {};
  }
}

export function pendingLandingSource(
  raw: string | undefined,
  origin: string,
  acquisition: Acquisition
): LandingSource | undefined {
  try {
    const url = new URL(origin);
    if (!officialUrl(url) || officialRealm(url.hostname) !== acquisition.realm) return;
    const pending = verify(raw);
    const source = pending ? { ...acquisition.source, ...supplemental(pending.source) } : undefined;
    return source && samePending(pending, acquisition.visitor_id, acquisition.realm, source)
      ? source
      : undefined;
  } catch {
    return;
  }
}

export const landingPendingSchema = pendingSchema;
