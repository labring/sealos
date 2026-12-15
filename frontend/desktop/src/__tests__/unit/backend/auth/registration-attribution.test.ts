import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderType, UserStatus } from 'prisma/global/generated/client';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  oauthProvider: { findUnique: vi.fn(), findFirst: vi.fn() },
  account: { findUnique: vi.fn() },
  restrictedUser: { findFirst: vi.fn() },
  user: { create: vi.fn(), update: vi.fn() },
  registrationSource: { create: vi.fn() },
  userSemChannel: { create: vi.fn() },
  task: { findMany: vi.fn() }
}));
vi.mock('@/services/backend/db/init', () => ({
  globalPrisma: {
    $transaction: mocks.transaction,
    oauthProvider: mocks.oauthProvider,
    account: mocks.account,
    restrictedUser: mocks.restrictedUser,
    user: mocks.user,
    userInfo: { findUnique: vi.fn().mockResolvedValue({ isInited: true }) }
  }
}));
vi.mock('@/services/backend/auth', () => ({ generateGlobalAccessToken: vi.fn(() => 'token') }));
vi.mock('@/api/platform', () => ({ uploadConvertData: vi.fn() }));
vi.mock('@/services/enable', () => ({
  enableSignUp: vi.fn(() => true),
  enableTracking: vi.fn(() => false),
  getRegionUid: vi.fn(() => 'region-uid'),
  getVersion: vi.fn(() => 'cn')
}));
vi.mock('@/services/backend/tracking', () => ({ trackSignUp: vi.fn() }));
vi.mock('@/services/backend/svc/bindProvider', () => ({ addOauthProvider: vi.fn() }));

import { getGlobalToken } from '@/services/backend/globalAuth';

describe('web registration SEM persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (run: any) => run(mocks));
    mocks.oauthProvider.findUnique.mockResolvedValue(null);
    mocks.restrictedUser.findFirst.mockResolvedValue(null);
    mocks.oauthProvider.findFirst.mockResolvedValue(null);
    mocks.account.findUnique.mockResolvedValue(null);
    mocks.user.create.mockResolvedValue({
      uid: 'user-uid',
      id: 'user-id',
      nickname: 'Alice',
      avatarUri: '',
      status: UserStatus.NORMAL_USER
    });
    mocks.task.findMany.mockResolvedValue([]);
  });

  it('persists bounded website attribution in the account creation transaction', async () => {
    await getGlobalToken({
      provider: ProviderType.EMAIL,
      providerId: 'alice@example.com',
      name: 'Alice',
      avatar_url: '',
      semData: {
        version: 1,
        channel: 'zhihu',
        additionalInfo: {
          searchEngine: 'social',
          campaign: 'developers',
          utm_content: 'deepseek-guide',
          semKeyword: 'deepseek',
          utm_term: 'deepseek',
          landing_page: '/blog/deepseek-guide',
          secret: 'never-persist'
        } as any
      }
    });
    expect(mocks.userSemChannel.create).toHaveBeenCalledWith({
      data: {
        userUid: 'user-uid',
        channel: 'zhihu',
        additionalInfo: {
          searchEngine: 'social',
          campaign: 'developers',
          utm_content: 'deepseek-guide',
          semKeyword: 'deepseek',
          landing_page: '/blog/deepseek-guide'
        }
      }
    });
  });

  it('drops unsafe attribution instead of persisting client-supplied PII', async () => {
    await getGlobalToken({
      provider: ProviderType.EMAIL,
      providerId: 'alice@example.com',
      name: 'Alice',
      avatar_url: '',
      semData: {
        version: 1,
        channel: 'user@example.com',
        additionalInfo: {
          semKeyword: '13812345678',
          landing_page: 'https://evil.test/private?secret=1'
        }
      }
    });
    expect(mocks.userSemChannel.create).not.toHaveBeenCalled();
  });

  it('preserves legacy SEM records that do not use the website attribution schema', async () => {
    const legacy = {
      channel: 'Legacy Search',
      additionalInfo: { searchEngine: 'legacy-engine', semKeyword: 'legacy keyword' }
    };
    await getGlobalToken({
      provider: ProviderType.EMAIL,
      providerId: 'alice@example.com',
      name: 'Alice',
      avatar_url: '',
      semData: legacy
    });
    expect(mocks.userSemChannel.create).toHaveBeenCalledWith({
      data: { userUid: 'user-uid', ...legacy }
    });
  });

  it('does not let an unversioned legacy record bypass PII filtering', async () => {
    await getGlobalToken({
      provider: ProviderType.EMAIL,
      providerId: 'alice@example.com',
      name: 'Alice',
      avatar_url: '',
      semData: {
        channel: 'user@example.com',
        additionalInfo: { semKeyword: '13812345678' }
      }
    });
    expect(mocks.userSemChannel.create).not.toHaveBeenCalled();
  });

  it('does not write SEM attribution for an existing account login', async () => {
    mocks.oauthProvider.findUnique.mockResolvedValueOnce({ userUid: 'user-uid' });
    mocks.oauthProvider.findUnique.mockResolvedValueOnce({
      user: {
        uid: 'user-uid',
        id: 'user-id',
        nickname: 'Alice',
        avatarUri: '',
        status: UserStatus.NORMAL_USER
      }
    });
    await getGlobalToken({
      provider: ProviderType.EMAIL,
      providerId: 'alice@example.com',
      name: 'Alice',
      avatar_url: '',
      semData: { channel: 'zhihu', additionalInfo: {} }
    });
    expect(mocks.userSemChannel.create).not.toHaveBeenCalled();
  });
  it('persists natural-search hostname and landing page for account attribution', async () => {
    await getGlobalToken({
      provider: ProviderType.EMAIL,
      providerId: 'alice@example.com',
      name: 'Alice',
      avatar_url: '',
      semData: {
        version: 1,
        channel: 'www.google.com',
        additionalInfo: {
          searchEngine: 'organic',
          utm_content: 'guide',
          landing_page: '/blog/guide'
        }
      }
    });
    expect(mocks.userSemChannel.create).toHaveBeenCalledWith({
      data: {
        userUid: 'user-uid',
        channel: 'www.google.com',
        additionalInfo: {
          searchEngine: 'organic',
          utm_content: 'guide',
          landing_page: '/blog/guide'
        }
      }
    });
  });
});
