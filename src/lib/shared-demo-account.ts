import { ForbiddenError } from '../shared/errors/app-error.js';

const sharedDemoEmails = new Set(['chef.rahima@heshel.com', 'chef.rahima@hesheli.com']);

export const sharedDemoAccessMessage = 'This setting is managed by Heshel for the shared demo account.';

export function isSharedDemoAccount(email: unknown): boolean {
  return typeof email === 'string' && sharedDemoEmails.has(email.trim().toLowerCase());
}

export function requirePersonalAccount(email: unknown): void {
  if (isSharedDemoAccount(email)) throw new ForbiddenError(sharedDemoAccessMessage);
}
