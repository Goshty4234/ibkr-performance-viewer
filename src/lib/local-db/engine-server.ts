import type { Row } from './tables';
import type { LocalTransport } from './query';
import { configuredLocalEmail, configuredLocalUserId } from './mode';
import type { LocalUser } from './client';

/**
 * The server side of local mode: finds the engine running on this PC and talks to its local database.
 * The engine runs without sign-in on a PC (ENGINE_AUTH=none), so no token is sent.
 */

const FIRST_PORT = 8765;
const PORTS = 21;
const MIN_API = 11; // first engine version holding the local database
const CACHE_MS = 30_000;

let found: { url: string; at: number } | null = null;

async function healthy(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/health`, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const h = (await res.json()) as { engine?: string; library?: boolean; api?: number };
    return h.engine === 'momentum-backtest' && !!h.library && (h.api ?? 0) >= MIN_API;
  } catch {
    return false;
  }
}

export async function engineUrl(): Promise<string> {
  if (found && Date.now() - found.at < CACHE_MS) return found.url;
  const candidates = process.env.ENGINE_LOCAL_URL
    ? [process.env.ENGINE_LOCAL_URL.replace(/\/$/, '')]
    : Array.from({ length: PORTS }, (_, i) => `http://127.0.0.1:${FIRST_PORT + i}`);
  for (const url of candidates) {
    if (await healthy(url)) {
      found = { url, at: Date.now() };
      return url;
    }
  }
  found = null;
  throw new Error(
    'Mode local : le moteur ne répond pas sur ce PC (ou il est trop ancien pour la base locale). Lance « python run_all.py » ou « Lancer le moteur.bat ».',
  );
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = await engineUrl();
  let res: Response;
  try {
    res = await fetch(`${url}${path}`, { ...init, cache: 'no-store' });
  } catch {
    found = null;
    throw new Error('Mode local : le moteur ne répond plus.');
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (typeof body.detail === 'string') detail = body.detail;
    } catch {
      /* not json */
    }
    throw new Error(`Base locale : ${detail || `HTTP ${res.status}`}`);
  }
  return (await res.json()) as T;
}

let owner: { user: LocalUser; at: number } | null = null;

/** The owner: the configured id, else the only account found in the local folder. */
export async function localOwner(): Promise<LocalUser> {
  if (owner && Date.now() - owner.at < CACHE_MS) return owner.user;
  let id = configuredLocalUserId();
  if (!id) {
    const { users } = await call<{ users: string[] }>('/library/db');
    if (users.length > 1) {
      throw new Error(
        `Mode local : plusieurs comptes dans le dossier (${users.join(', ')}). Indique le tien dans NEXT_PUBLIC_IBKR_LOCAL_USER_ID.`,
      );
    }
    id = users[0] ?? 'local';
  }
  const user = { id, email: configuredLocalEmail() };
  owner = { user, at: Date.now() };
  return user;
}

export function serverTransport(): LocalTransport {
  const base = async (table: string) => `/library/db/${encodeURIComponent((await localOwner()).id)}/${encodeURIComponent(table)}`;
  return {
    async rows(table) {
      return (await call<{ rows: Row[] }>(await base(table))).rows;
    },
    async upsert(table, rows, key) {
      const body = JSON.stringify({ rows, key });
      return (await call<{ rows: Row[] }>(`${await base(table)}/upsert`, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })).rows;
    },
    async remove(table, keys, key) {
      const body = JSON.stringify({ keys, key });
      return (await call<{ deleted: number }>(`${await base(table)}/delete`, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })).deleted;
    },
  };
}
