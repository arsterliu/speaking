import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { createAuthMiddleware, APIError } from 'better-auth/api';
import { username } from 'better-auth/plugins/username';
import { PostgresDialect } from 'kysely';
import { requireValue } from './errors.mjs';

export const passwordIdentityIssuer = 'https://speaking.internal/credentials-v1';
const usernamePattern = /^[a-z][a-z0-9_]{3,31}$/u;
export function loginName(value) {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  requireValue(usernamePattern.test(name), 'INVALID_USERNAME', '账号须为 4—32 位字母、数字或下划线，并以字母开头。');
  return name;
}
export function appOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('SPEAKING_APP_URL must be an origin'); }
  requireValue(url.origin === value && !url.username && !url.password
    && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)),
  'INVALID_APP_URL', '应用地址须为 HTTPS 来源；仅本机允许 HTTP。', 500);
  return url.origin;
}

export function createAccountAuth({ pool, baseURL, secret, recoverySink } = {}) {
  appOrigin(baseURL);
  requireValue(pool && typeof secret === 'string' && secret.length >= 32,
    'AUTH_NOT_CONFIGURED', '账号服务尚未配置。', 503);
  const registration = new AsyncLocalStorage();
  const auth = betterAuth({
    appName: '开口小伙伴', baseURL, basePath: '/api/auth', secret,
    database: { dialect: new PostgresDialect({ pool }), type: 'postgres', schemaName: 'speaking' },
    trustedOrigins: [baseURL],
    user: { modelName: 'auth_users' },
    account: { modelName: 'auth_credentials', accountLinking: { enabled: false } },
    verification: { modelName: 'auth_verifications' },
    session: { modelName: 'auth_sessions', expiresIn: 8 * 60 * 60, updateAge: 60 * 60,
      cookieCache: { enabled: false } },
    advanced: { cookiePrefix: 'speaking_auth', useSecureCookies: baseURL.startsWith('https:'),
      defaultCookieAttributes: { httpOnly: true, sameSite: 'strict', path: '/' },
      database: { generateId: () => randomUUID() }, ipAddress: { ipAddressHeaders: ['x-real-ip'] } },
    emailAndPassword: { enabled: true, autoSignIn: false, minPasswordLength: 12, maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: recoverySink ? async data => recoverySink(data) : undefined },
    plugins: [username({ minUsernameLength: 4, maxUsernameLength: 32, usernameValidator: value => usernamePattern.test(value),
      usernameNormalization: value => value.toLowerCase() })],
    rateLimit: { enabled: true, storage: 'database', modelName: 'auth_rate_limits', window: 60, max: 60,
      customRules: { '/sign-in/username': { window: 60, max: 90 }, '/sign-up/email': { window: 60, max: 30 },
        '/reset-password': { window: 60, max: 5 } } },
    hooks: { before: createAuthMiddleware(async ctx => {
      if (ctx.path === '/sign-up/email' && !registration.getStore()) {
        throw new APIError('FORBIDDEN', { message: 'REGISTRATION_REQUIRES_INVITATION' });
      }
    }) },
    databaseHooks: { session: { create: { before: async session => {
      const account = (await pool.query('SELECT status FROM speaking.accounts WHERE auth_issuer = $1 AND auth_subject = $2', [passwordIdentityIssuer, session.userId])).rows[0];
      if (account?.status === 'disabled') throw new APIError('FORBIDDEN', { message: 'ACCOUNT_UNAVAILABLE' });
    } } } },
    logger: { disabled: true },
  });
  async function dispatch(path, body, headers = new Headers()) {
    const requestHeaders = new Headers(headers);
    requestHeaders.set('content-type', 'application/json');
    requestHeaders.set('origin', baseURL);
    return auth.handler(new Request(`${baseURL}/api/auth${path}`, { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) }));
  }
  return {
    auth,
    baseURL,
    dispatch,
    // Internal only: caller has validated an invitation or is the deployment CLI.
    register: ({ username: value, password, name }, headers) => {
      const accountName = loginName(value);
      return registration.run(true, () => dispatch('/sign-up/email', {
        username: accountName, displayUsername: accountName, email: `${accountName}@accounts.speaking.invalid`,
        name, password,
      }, headers));
    },
    session: headers => auth.api.getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } }),
  };
}
