import type { Response } from 'express';
import { env } from '../../config/env.js';

export function clearAuthCookies(res: Response) {
  const secure = env.NODE_ENV === 'production';
  const options = { path: '/', httpOnly: true, secure, sameSite: secure ? 'none' : 'lax' } as const;
  for (const name of ['accessToken', 'refreshToken', 'betterAuthSession']) {
    res.clearCookie(name, options);
  }
  for (const suffix of ['session_token', 'session_data', 'dont_remember', 'two_factor', 'trust_device', 'passkey_challenge']) {
    res.clearCookie(`heshel.${suffix}`, options);
    if (secure) res.clearCookie(`__Secure-heshel.${suffix}`, options);
  }
}

export default { clearAuthCookies };
