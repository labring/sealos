import { z } from 'zod';

export const ACQUISITION_COOKIE = 'sealos_acquisition_v1';
const permission = z.enum(['granted', 'denied', 'unspecified']);
const label = z
  .string()
  .max(100)
  .refine((value) => !/\p{Cc}/u.test(value));
const safeUrl = z
  .string()
  .max(250)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  });
const ISO_DATE_TOKEN =
  /^(?:19|20)\d{2}(?:(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|([-/.])(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01]))$/;
const versionTag = /(^|[^\p{L}\d])[\p{L}]+\d{1,2}(?=$|[^\p{L}\d])/gu;
const longDigitToken = /\+?\d(?:[\s._/,+-]*\d)*/g;
const hasLongDigitToken = (value: string) => {
  const normalized = value.replace(versionTag, '$1 ');
  return Array.from(normalized.matchAll(longDigitToken)).some((match) => {
    const digitCount = match[0].replace(/\D/g, '').length;
    if (digitCount < 7) return false;
    return !(digitCount === 8 && !match[0].startsWith('+') && ISO_DATE_TOKEN.test(match[0]));
  });
};
const marketingLabel = z
  .string()
  .max(128)
  .refine(
    (value) =>
      /^[\p{L}\p{N} _.:/+,-]+$/u.test(value) &&
      !/^[a-z][a-z0-9+.-]*:/i.test(value) &&
      !value.includes('@') &&
      !value.includes('://') &&
      !value.includes('//') &&
      !hasLongDigitToken(value)
  );
const landingPath = z
  .string()
  .max(160)
  .refine((value) => {
    if (!value.startsWith('/') || value.includes('\\')) return false;
    const candidates = [value];
    for (let depth = 0; depth < 3; depth++) {
      try {
        const decoded = decodeURIComponent(candidates[candidates.length - 1]);
        if (decoded === candidates[candidates.length - 1]) break;
        candidates.push(decoded);
      } catch {
        return false;
      }
    }
    return candidates.every(
      (candidate) =>
        !/\p{Cc}/u.test(candidate) &&
        !candidate.includes('\\') &&
        !candidate.includes('//') &&
        !candidate.includes('?') &&
        !candidate.includes('#') &&
        !candidate.includes('@') &&
        !hasLongDigitToken(candidate)
    );
  });
const knownAiSources = new Set([
  'chatgpt.com',
  'chat.openai.com',
  'claude.ai',
  'perplexity.ai',
  'www.perplexity.ai',
  'chat.deepseek.com',
  'deepseek.com',
  'kimi.moonshot.cn',
  'kimi.ai',
  'kimi.com',
  'www.kimi.com',
  'doubao.com',
  'www.doubao.com',
  'yuanbao.tencent.com',
  'metaso.cn',
  'www.metaso.cn',
  'gemini.google.com',
  'copilot.microsoft.com',
  'grok.com',
  'chat.qwen.ai',
  'tongyi.aliyun.com'
]);
const knownSearchSources = [
  /^(?:www\.|m\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/i,
  /^(?:www\.|m\.|wap\.)?baidu\.com$/i,
  /^(?:www\.|cn\.|m\.)?bing\.com$/i,
  /^(?:www\.|m\.)?sogou\.com$/i,
  /^(?:www\.|m\.)?so\.com$/i,
  /^(?:www\.|m\.)?sm\.cn$/i,
  /^(?:www\.|m\.)?quark\.cn$/i,
  /^(?:www\.|m\.)?duckduckgo\.com$/i,
  /^(?:search\.)?yahoo\.com$/i,
  /^(?:www\.|m\.)?yandex\.(?:com|ru)$/i,
  /^search\.brave\.com$/i,
  /^(?:www\.)?ecosia\.org$/i
];
function knownOrganicSource(value: string): boolean {
  return (
    knownAiSources.has(value.toLowerCase()) ||
    knownSearchSources.some((pattern) => pattern.test(value))
  );
}
const coreSourceLabel = z
  .string()
  .min(1)
  .max(100)
  .refine(
    (value) =>
      !/\p{Cc}/u.test(value) &&
      !value.includes('@') &&
      !/^[a-z][a-z0-9+.-]*:/i.test(value) &&
      !value.includes('://') &&
      !value.includes('//') &&
      (knownOrganicSource(value) ||
        !/^(?:www\.)?(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}]{2,}(?::\d+)?(?:[/?#]|$)/iu.test(
          value
        )) &&
      !hasLongDigitToken(value)
  );
export const AcquisitionSchema = z.object({
  version: z.literal(1),
  realm: z.enum(['china', 'global']),
  visitor_id: z.string().uuid(),
  consent: z.object({
    analytics_storage: z.literal('granted'),
    ad_storage: permission,
    ad_user_data: permission,
    ad_personalization: permission
  }),
  source: z
    .object({
      source: label.optional(),
      medium: label.optional(),
      campaign: label.optional(),
      utm_content: marketingLabel.optional(),
      utm_term: marketingLabel.optional(),
      landing_page: landingPath.optional(),
      referrer: safeUrl.optional(),
      timestamp: z
        .union([z.string().max(40).datetime(), z.number().finite().nonnegative()])
        .optional()
    })
    .optional(),
  sea_attr: z
    .string()
    .max(512)
    .regex(/^[A-Za-z0-9_-]+={0,2}$/)
    .optional()
});
export const AppAnalyticsContextSchema = AcquisitionSchema.extend({
  subject_id: z.string().uuid(),
  installation_id: z
    .string()
    .regex(/^install-[a-f0-9]{32}$/)
    .optional()
});
export type Acquisition = z.infer<typeof AcquisitionSchema>;
export type AppAnalyticsContext = z.infer<typeof AppAnalyticsContextSchema>;

const acquisitionSourceSchema = AcquisitionSchema.shape.source.unwrap();

export function analyticsSourceFromParams(
  params: Record<string, unknown>
): Acquisition['source'] | undefined {
  const source: NonNullable<Acquisition['source']> = {};
  for (const key of ['utm_content', 'utm_term', 'landing_page'] as const) {
    const schema = key === 'landing_page' ? landingPath : acquisitionSourceSchema.shape[key];
    const parsed = schema.safeParse(params[key]);
    if (parsed.success && parsed.data !== undefined) source[key] = parsed.data;
  }
  return Object.keys(source).length > 0 ? source : undefined;
}

export function registrationSourceFromParams(
  params: Record<string, unknown>
): Acquisition['source'] | undefined {
  const source = { ...analyticsSourceFromParams(params) };
  for (const key of ['source', 'medium', 'campaign'] as const) {
    const parsed = coreSourceLabel.safeParse(params[`utm_${key}`]);
    if (parsed.success) source[key] = parsed.data;
  }
  return Object.keys(source).length > 0 ? source : undefined;
}

/** Cookies are browser observations, never verified advertising consent or authentication. */
export function readAcquisitionCookie(
  raw: unknown,
  realm: Acquisition['realm']
): Acquisition | undefined {
  try {
    if (typeof raw !== 'string' || raw.length > 2400 || !/^[A-Za-z0-9_-]+$/.test(raw)) return;
    const bytes = Buffer.from(raw, 'base64url');
    if (bytes.length > 1800 || bytes.toString('base64url') !== raw) return;
    const result = AcquisitionSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    if (!result.success || result.data.realm !== realm) return;
    const data = result.data;
    if (data.source) {
      delete data.source.utm_content;
      delete data.source.utm_term;
      delete data.source.landing_page;
    }
    if (
      ![data.consent.ad_storage, data.consent.ad_user_data, data.consent.ad_personalization].every(
        (value) => value === 'granted'
      )
    )
      delete data.sea_attr;
    return data;
  } catch {
    return;
  }
}
