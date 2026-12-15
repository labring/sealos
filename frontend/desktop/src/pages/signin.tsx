// import SigninComponent from '@/components/signin';
import { useConfigStore } from '@/stores/config';
import { ensureLocaleCookie } from '@/utils/ssrLocale';
import {
  prepareInviteForSignin,
  type SigninInviteIssue
} from '@/services/backend/activity/registration';
import { Box } from '@chakra-ui/react';
import type { GetServerSidePropsContext } from 'next';
import { QueryClient, dehydrate } from '@tanstack/react-query';
import { serverSideTranslations } from 'next-i18next/serverSideTranslations';
import Head from 'next/head';
import { useEffect } from 'react';
import { useRouter } from 'next/router';
import Script from 'next/script';
import useScriptStore from '@/stores/script';
import SignLayout from '@/components/v2/SignLayout';
import SigninComponent from '@/components/v2/Sign';
import SigninInviteNotice from '@/components/v2/SigninInviteNotice';
import { useSemParams } from '@/hooks/useSemParams';
import { setAdClickData, setUserSemData } from '@/utils/sessionConfig';
import { setPendingOauth2RequestId, setPendingCodeRequestId } from '@/utils/oauth2';
import { prepareLandingAttribution } from '@/services/backend/oauth2/analytics-landing';
import type { SemData } from '@/types/sem';

export default function SigninPage({
  inviteIssue = null,
  initialSemData = null
}: {
  inviteIssue?: SigninInviteIssue | null;
  initialSemData?: SemData | null;
}) {
  const { layoutConfig, authConfig } = useConfigStore();
  const { setCaptchaIsLoad } = useScriptStore();
  const router = useRouter();

  // Grab params from ad clicks and store in local storage
  const { adClickData, semData } = useSemParams();
  useEffect(() => {
    if (adClickData) {
      setAdClickData(adClickData);
    }

    if (semData || initialSemData) setUserSemData(semData || initialSemData!);
  }, [semData, initialSemData]);

  useEffect(() => {
    if (!router.isReady) return;
    const requestId =
      typeof router.query.oauth2_request_id === 'string' ? router.query.oauth2_request_id : '';
    if (requestId) {
      setPendingOauth2RequestId(requestId);
    }
  }, [router.isReady, router.query.oauth2_request_id]);

  useEffect(() => {
    if (router.isReady && typeof router.query.oauth_code_request_id === 'string') {
      setPendingCodeRequestId(router.query.oauth_code_request_id);
    }
  }, [router.isReady, router.query.oauth_code_request_id]);

  return (
    <Box>
      <Head>
        <title>{layoutConfig?.meta.title}</title>
        <meta name="description" content={layoutConfig?.meta.description} />
        <link rel="shortcut icon" href={layoutConfig?.logo ? layoutConfig?.logo : '/favicon.ico'} />
        <link rel="icon" href={layoutConfig?.logo ? layoutConfig?.logo : '/favicon.ico'} />
      </Head>
      {authConfig?.captcha.ali.enabled && (
        <Script
          src="https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js"
          onLoad={() => {
            setCaptchaIsLoad();
          }}
        />
      )}
      {/* {layoutConfig?.meta.scripts?.map((item, i) => {
        return <Script key={i} {...item} />;
      })} */}

      <SignLayout>
        <SigninComponent
          notice={
            inviteIssue && (
              <SigninInviteNotice issue={inviteIssue} onRetry={() => router.reload()} />
            )
          }
        />
      </SignLayout>
    </Box>
  );
}

export async function getServerSideProps({ req, res, query, locales }: GetServerSidePropsContext) {
  res.setHeader('Cache-Control', 'private, no-store');
  const local = ensureLocaleCookie({ req, res, defaultLocale: 'en' });
  const inviteIssue = await prepareInviteForSignin({ req, res, invite: query.invite });
  const landing = await prepareLandingAttribution(req, res);
  if (landing.redirect) {
    return { redirect: { destination: landing.redirect, permanent: false } };
  }

  const queryClient = new QueryClient();
  const props = {
    inviteIssue,
    initialSemData: landing.semData ?? null,
    ...(await serverSideTranslations(local, undefined, null, locales || [])),
    dehydratedState: dehydrate(queryClient)
  };
  return {
    props
  };
}
