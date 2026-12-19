import auth from './auth.js';
import prisma from './prisma.js';

export async function resolveAuthSession(headers: Headers, forwardCookies?: (cookies: string[]) => void) {
  const getSession = (requestHeaders: Headers) => auth.api.getSession({
    headers: requestHeaders,
    returnHeaders: true,
    query: { disableCookieCache: true },
  });
  let result = await getSession(headers);
  // A page request may still carry a bearer token from before session rotation.
  if (!result.response && headers.has('authorization') && headers.has('cookie')) {
    const cookieHeaders = new Headers(headers);
    cookieHeaders.delete('authorization');
    result = await getSession(cookieHeaders);
  }
  const { response, headers: responseHeaders } = result;
  if (!response) return null;
  // An in-flight request with an expired token must not clear a newer browser cookie.
  const cookies = responseHeaders?.getSetCookie() ?? [];
  if (cookies.length) forwardCookies?.(cookies);

  const user = await prisma.user.findUnique({
    where: { id: response.user.id },
    select: {
      id: true, name: true, email: true, emailVerified: true, image: true,
      role: true, status: true, isBanned: true, bio: true, coverImage: true, phone: true,
    },
  });
  if (!user || user.status !== 'ACTIVE' || user.isBanned || !user.emailVerified) return null;
  return { user, session: response.session };
}
