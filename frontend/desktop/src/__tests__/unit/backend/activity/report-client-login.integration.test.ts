import { randomUUID } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/backend/db/init', async () => {
  const datasourceUrl = process.env.ACTIVITY_TEST_DATABASE_URL;
  if (!datasourceUrl) return { globalPrisma: undefined };
  const url = new URL(datasourceUrl);
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/activity_test') {
    throw new Error('Refusing non-disposable test database');
  }
  if (process.env.ACTIVITY_TEST_PROVIDER === 'cockroachdb') {
    const { PrismaClient } = await import('prisma/global/generated/client');
    return { globalPrisma: new PrismaClient({ datasourceUrl }) };
  }
  const { PrismaClient } = await import('prisma/providers/postgresql/global/generated/client');
  return { globalPrisma: new PrismaClient({ datasourceUrl }) };
});
vi.mock('@/services/backend/activity/rewards', () => ({ checkAndGrantUserRewards: vi.fn() }));

import handler from '@/pages/api/account/desktop/reportClientLogin';
import { generateOAuth2AccessToken } from '@/services/backend/auth';
import { globalPrisma as db } from '@/services/backend/db/init';

const clientId = 'sealox-desktop-bja';

async function report(userUid: string) {
  const claims = { sub: userUid, user_id: userUid, client_id: clientId };
  const signed = generateOAuth2AccessToken(claims);
  const json =
    vi.fn<(body: { code: number; message: string; data: { firstReport?: true } | null }) => void>();
  await handler(
    { method: 'POST', headers: { authorization: signed }, body: {} } as NextApiRequest,
    { json } as unknown as NextApiResponse
  );
  expect(json).toHaveBeenCalledOnce();
  return json.mock.calls[0][0];
}

describe.skipIf(!process.env.ACTIVITY_TEST_DATABASE_URL)(
  'reportClientLogin with a disposable activity database',
  () => {
    const userUids: string[] = [];
    let registeredId: string | undefined;
    const fixtureUser = () => {
      const uid = randomUUID();
      userUids.push(uid);
      return uid;
    };

    beforeAll(async () => {
      vi.stubGlobal('AppConfig', { desktop: { auth: { jwt: { global: 'test-report-login' } } } });
      const registered = await db.oAuthClient.create({
        data: {
          clientId,
          clientType: 'PUBLIC',
          name: 'Desktop report test client',
          allowedGrantTypes: ['authorization_code', 'refresh_token'],
          redirectUris: ['http://127.0.0.1/callback']
        }
      });
      registeredId = registered.id;
    });

    afterEach(async () => {
      await db.desktopLoginRecord.deleteMany({ where: { userUid: { in: userUids.splice(0) } } });
    });

    afterAll(async () => {
      try {
        if (registeredId) await db.oAuthClient.delete({ where: { id: registeredId } });
      } finally {
        vi.unstubAllGlobals();
        await db.$disconnect();
      }
    });

    it('signals the first successful report, but not the next one', async () => {
      const uid = fixtureUser();
      expect(await report(uid)).toEqual({ code: 200, message: '', data: { firstReport: true } });
      expect(await report(uid)).toEqual({ code: 200, message: '', data: {} });
    });

    it('refreshes lastSeenAt but does not signal an existing historical record', async () => {
      const uid = fixtureUser();
      const past = new Date('2024-01-01T00:00:00.000Z');
      await db.desktopLoginRecord.create({
        data: { userUid: uid, firstSeenAt: past, lastSeenAt: past, clientVersion: '1.2.3' }
      });

      expect(await report(uid)).toEqual({ code: 200, message: '', data: {} });
      const row = await db.desktopLoginRecord.findUniqueOrThrow({ where: { userUid: uid } });
      expect(row.firstSeenAt).toEqual(past);
      expect(row.lastSeenAt.getTime()).toBeGreaterThan(past.getTime());
      expect(row.clientVersion).toBe('1.2.3');
      expect(row.authSource).toBe(`oauth2_client:${clientId}`);
    });

    it('signals exactly one of eight concurrent reports for the same new account', async () => {
      const uid = fixtureUser();
      const results = await Promise.all(Array.from({ length: 8 }, () => report(uid)));

      expect(results.map(({ code }) => code)).toEqual(Array(8).fill(200));
      const payloads = results.map(({ data }) => data);
      expect(payloads.filter((data) => data?.firstReport === true)).toEqual([
        { firstReport: true }
      ]);
      expect(payloads.filter((data) => data?.firstReport !== true)).toEqual(Array(7).fill({}));
      expect(await db.desktopLoginRecord.count({ where: { userUid: uid } })).toBe(1);
    });
  }
);
