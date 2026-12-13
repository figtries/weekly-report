import { cookies } from 'next/headers';

import { accountOf, readAuth, SESSION_COOKIE } from './auth-store';
import type { Access } from './roles';

/**
 * What the signed-in account may do on Billing for this project: 'none', 'view' or
 * 'edit'. Read on the server, so money never reaches an account without access. An
 * account limited to other projects gets 'none' here too. Call after a request read
 * (the cookie) and before any money is read.
 */
export async function billingAccessFor(projectId: string): Promise<Access> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const account = accountOf(await readAuth(), token);
  if (!account) return 'none';
  if (account.projects !== 'all' && !account.projects.includes(projectId)) return 'none';
  return account.access.billing ?? 'none';
}
