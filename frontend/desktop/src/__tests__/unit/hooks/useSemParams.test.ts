import { useSemParams } from '@/hooks/useSemParams';

const router = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));
vi.mock('next/router', () => ({ useRouter: () => router }));

describe('registration UTM parameters', () => {
  beforeEach(() => {
    router.query = {};
  });

  it('maps website UTM and landing page into the existing SEM record', () => {
    router.query = {
      utm_source: 'zhihu',
      utm_medium: 'social',
      utm_campaign: 'developers',
      utm_content: 'deepseek-guide',
      utm_term: 'deepseek',
      landing_page: '/blog/deepseek-guide'
    };
    expect(useSemParams()).toEqual({
      semData: {
        version: 1,
        channel: 'zhihu',
        additionalInfo: {
          searchEngine: 'social',
          campaign: 'developers',
          utm_content: 'deepseek-guide',
          semKeyword: 'deepseek',
          utm_term: 'deepseek',
          landing_page: '/blog/deepseek-guide'
        }
      }
    });
  });

  it('drops unsafe marketing fields without inventing source attribution', () => {
    router.query = {
      utm_source: 'user@example.com',
      utm_medium: 'social',
      utm_content: 'https://evil.test/private',
      utm_term: '13812345678',
      landing_page: '/blog/%250Asecret'
    };
    expect(useSemParams().semData).toEqual({
      version: 1,
      channel: 'social',
      additionalInfo: { searchEngine: 'social' }
    });
  });

  it('keeps legacy search SEM parameters authoritative', () => {
    router.query = {
      s: 'legacy-search',
      search: 'legacy-engine',
      k: 'legacy-keyword',
      utm_source: 'zhihu',
      utm_content: 'ignored'
    };
    expect(useSemParams().semData).toEqual({
      channel: 'legacy-search',
      additionalInfo: { searchEngine: 'legacy-engine', semKeyword: 'legacy-keyword' }
    });
  });
});
