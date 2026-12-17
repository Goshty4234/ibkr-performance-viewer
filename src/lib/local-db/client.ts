/**
 * The site's database client when no online database is configured (local mode, on the owner's PC):
 * same calls as the Supabase client the code already uses, backed by the engine's local folder.
 * There is one person here, the owner, so there is no sign-in: auth always answers with that person.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { LocalQuery, type LocalTransport } from './query';

export interface LocalUser {
  id: string;
  email: string;
}

const LOCAL_ONLY = 'Indisponible en mode local (aucune base en ligne branchée).';

function localUserObject(u: LocalUser) {
  return {
    id: u.id,
    email: u.email,
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: { provider: 'local' },
    user_metadata: {},
    created_at: '1970-01-01T00:00:00.000Z',
  };
}

/** What the storage bucket answers here: nothing online, so results live in the local library only. */
function localBucket() {
  const none = { data: null, error: { message: LOCAL_ONLY, name: 'LocalMode', statusCode: '501' } };
  return {
    upload: async () => none,
    download: async () => none,
    createSignedUrl: async () => none,
    list: async () => ({ data: [], error: null }),
    remove: async () => ({ data: [], error: null }),
  };
}

export function createLocalClient(transport: LocalTransport, owner: () => Promise<LocalUser>): SupabaseClient {
  const session = async () => {
    const u = localUserObject(await owner());
    return {
      access_token: 'local',
      refresh_token: 'local',
      token_type: 'bearer',
      expires_in: 3600 * 24 * 365,
      expires_at: Math.floor(Date.now() / 1000) + 3600 * 24 * 365,
      user: u,
    };
  };
  const failed = (e: unknown) => ({ message: e instanceof Error ? e.message : String(e), name: 'LocalMode', status: 503 });
  const auth = {
    getUser: async () => {
      try {
        return { data: { user: localUserObject(await owner()) }, error: null };
      } catch (e) {
        return { data: { user: null }, error: failed(e) };
      }
    },
    getSession: async () => {
      try {
        return { data: { session: await session() }, error: null };
      } catch (e) {
        return { data: { session: null }, error: failed(e) };
      }
    },
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    signOut: async () => ({ error: null }),
    signInWithPassword: async () => ({ data: { user: null, session: null }, error: { message: LOCAL_ONLY } }),
    signUp: async () => ({ data: { user: null, session: null }, error: { message: LOCAL_ONLY } }),
    resetPasswordForEmail: async () => ({ data: null, error: { message: LOCAL_ONLY } }),
    updateUser: async () => ({ data: { user: null }, error: { message: LOCAL_ONLY } }),
    exchangeCodeForSession: async () => ({ data: { user: null, session: null }, error: { message: LOCAL_ONLY } }),
  };

  // The few database functions the site calls. Storage profile: no online quota, results stay in the
  // local library (quota 0 means nothing is uploaded and nothing online is ever cleaned to make room).
  const rpc = async (name: string) => {
    if (name === 'is_admin') return { data: false, error: null };
    if (name === 'my_storage_profile') {
      return { data: { is_admin: false, tier: 'lean', quota_bytes: 0, used_bytes: 0, db_bytes: 0, runs: 0, configs: 0 }, error: null };
    }
    return { data: null, error: { message: LOCAL_ONLY, code: 'LOCAL' } };
  };

  const client = {
    from: (table: string) => new LocalQuery(transport, table),
    auth,
    rpc,
    storage: { from: () => localBucket() },
  };
  return client as unknown as SupabaseClient;
}
