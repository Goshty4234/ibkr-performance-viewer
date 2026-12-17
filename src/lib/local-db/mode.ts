/**
 * Local mode: the site runs on the owner's PC with no online database. It is on as soon as no
 * Supabase project is configured (NEXT_PUBLIC_SUPABASE_URL empty), or when IBKR_LOCAL=1 forces it.
 * Putting the Supabase variables back switches the site online again, with no code change.
 */

const PLACEHOLDER_URL = 'https://placeholder.supabase.co';

export function isLocalMode(): boolean {
  if (process.env.NEXT_PUBLIC_IBKR_LOCAL === '1') return true;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  return !url || url === PLACEHOLDER_URL;
}

/** The owner's account id in the local folder (the same id as online, so every folder still matches). */
export function configuredLocalUserId(): string | null {
  const id = process.env.NEXT_PUBLIC_IBKR_LOCAL_USER_ID?.trim();
  return id ? id : null;
}

export function configuredLocalEmail(): string {
  return process.env.NEXT_PUBLIC_IBKR_LOCAL_EMAIL?.trim() || 'local@ibkr';
}

/** Only this computer may use a site that has no sign-in, unless IBKR_LOCAL_ALLOW_LAN=1. */
export function localHostAllowed(host: string | null): boolean {
  if (process.env.IBKR_LOCAL_ALLOW_LAN === '1') return true;
  const name = (host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
}
