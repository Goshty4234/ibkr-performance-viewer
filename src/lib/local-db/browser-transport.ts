import type { Row } from './tables';
import type { LocalTransport } from './query';
import type { LocalUser } from './client';

/** The browser side of local mode: the site's own server relays to the engine (same origin, no CORS). */

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/local-db/${path}`, { ...init, cache: 'no-store' });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(body.error || `Base locale : HTTP ${res.status}`);
  return body;
}

let me: Promise<LocalUser> | null = null;

export function browserOwner(): Promise<LocalUser> {
  if (!me) {
    me = call<LocalUser>('me').catch((e) => {
      me = null;
      throw e;
    });
  }
  return me;
}

export function browserTransport(): LocalTransport {
  const t = (table: string) => `t/${encodeURIComponent(table)}`;
  const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return {
    async rows(table) {
      return (await call<{ rows: Row[] }>(t(table))).rows;
    },
    async upsert(table, rows, key) {
      return (await call<{ rows: Row[] }>(`${t(table)}/upsert`, post({ rows, key }))).rows;
    },
    async remove(table, keys, key) {
      return (await call<{ deleted: number }>(`${t(table)}/delete`, post({ keys, key }))).deleted;
    },
  };
}
