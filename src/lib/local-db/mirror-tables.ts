'use client';

import { isGuest } from '@/lib/guest';
import { createClient } from '@/lib/supabase/client';
import { useEngineStore } from '@/lib/engine/store';
import { isLocalMode } from './mode';
import { LOCAL_TABLES, type Row } from './tables';

/**
 * Keeps in the local folder a full copy of every table of the account, so the site can run with no
 * online database at all (local mode) and nothing online is missing from the PC. Online only: each
 * time a local engine is found (and at most every few minutes), every table is read whole and written
 * to <data folder>/db/<account>/<table>.json. Silent: a failure never reaches the person, the next
 * pass retries.
 */

const MIN_API = 11; // first engine version holding the local database
const EVERY_MS = 5 * 60_000;
const PAGE = 1000;

let lastRun = 0;
let running: Promise<MirrorReport | null> | null = null;

export interface MirrorReport {
  at: string;
  tables: Record<string, number>;
  failed: string[];
}

async function readAll(table: string): Promise<Row[]> {
  const supabase = createClient();
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select('*').range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as Row[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** Copies every table now; null when there is nothing to do here (local mode, guest, no recent engine). */
export async function mirrorTablesNow(): Promise<MirrorReport | null> {
  if (running) return running;
  running = (async () => {
    if (typeof window === 'undefined' || isLocalMode() || isGuest()) return null;
    const { engine, client } = useEngineStore.getState();
    if (!client || engine?.kind !== 'local' || !engine.health.library || (engine.health.api ?? 0) < MIN_API) return null;
    const { data: { user } } = await createClient().auth.getUser();
    if (!user) return null;
    const report: MirrorReport = { at: new Date().toISOString(), tables: {}, failed: [] };
    for (const table of LOCAL_TABLES) {
      try {
        const rows = await readAll(table);
        await client.libPut(`db/${user.id}/${table}`, JSON.stringify({ rows }));
        report.tables[table] = rows.length;
      } catch {
        // A table the online database does not have (older schema) or a write that failed: the
        // previous copy stays as it was, and the next pass tries again.
        report.failed.push(table);
      }
    }
    lastRun = Date.now();
    try {
      window.localStorage.setItem('ibkr-local-db-mirror', JSON.stringify(report));
    } catch {
      /* private mode */
    }
    return report;
  })().finally(() => {
    running = null;
  });
  return running;
}

let started = false;

/** Mirrors once the local engine answers, then every few minutes while it keeps answering. */
export function startTableMirror(): void {
  if (started || typeof window === 'undefined' || isLocalMode()) return;
  started = true;
  const maybe = () => {
    if (Date.now() - lastRun < EVERY_MS) return;
    const { status, engine } = useEngineStore.getState();
    if (status === 'ready' && engine?.kind === 'local') void mirrorTablesNow();
  };
  useEngineStore.subscribe(maybe);
  window.setInterval(maybe, 60_000);
  maybe();
}
