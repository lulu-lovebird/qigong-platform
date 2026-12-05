import * as oidc from 'openid-client';
import {
  loadAdminOidcEnvironment,
  validateVerifiedAdminClaims,
  validateVerifiedAdminUserInfo
} from '@qigong/identity';
import type { AdminAuthProvider } from './admin-auth.js';

export const createAdminOidcProvider = (): Promise<AdminAuthProvider> => {
  const environment = loadAdminOidcEnvironment();
  let cachedConfiguration: oidc.Configuration | undefined;
  let pendingDiscovery: Promise<oidc.Configuration> | undefined;

  const getConfiguration = async (): Promise<oidc.Configuration> => {
    if (cachedConfiguration) return cachedConfiguration;
    if (!pendingDiscovery) {
      pendingDiscovery = oidc
        .discovery(
          new URL(environment.ADMIN_OIDC_ISSUER_URL),
          environment.ADMIN_OIDC_CLIENT_ID,
          undefined,
          oidc.None()
        )
        .then((config) => {
          cachedConfiguration = config;
          return config;
        })
        .finally(() => {
          pendingDiscovery = undefined;
        });
    }
    return pendingDiscovery;
  };

  return Promise.resolve({
    callbackUrl: environment.ADMIN_OIDC_REDIRECT_URI,
    async begin(verifier, state, nonce) {
      const configuration = await getConfiguration();
      return oidc.buildAuthorizationUrl(configuration, {
        redirect_uri: environment.ADMIN_OIDC_REDIRECT_URI,
        scope: environment.ADMIN_OIDC_SCOPES,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce
      });
    },
    async complete(url, verifier, state, nonce) {
      const configuration = await getConfiguration();
      const tokens = await oidc.authorizationCodeGrant(configuration, url, {
        pkceCodeVerifier: verifier,
        expectedState: state,
        expectedNonce: nonce,
        idTokenExpected: true
      });
      const claims = validateVerifiedAdminClaims(tokens.claims(), environment);
      const userinfo = configuration.serverMetadata().userinfo_endpoint
        ? validateVerifiedAdminUserInfo(
            await oidc.fetchUserInfo(configuration, tokens.access_token, claims.sub),
            claims.sub
          )
        : undefined;
      // UserInfo is authoritative when it supplies an email. Never treat an unverified
      // value as verified, or use email/name to identify or authorize another account.
      const name = userinfo?.name ?? claims.name;
      const email = userinfo?.email ?? claims.email;
      const emailVerified =
        userinfo?.email !== undefined
          ? userinfo.email_verified === true
          : claims.email_verified === true;
      return {
        iss: claims.iss,
        sub: claims.sub,
        ...(name ? { name } : {}),
        ...(email && emailVerified ? { verifiedEmail: email } : {})
      };
    }
  });
};
