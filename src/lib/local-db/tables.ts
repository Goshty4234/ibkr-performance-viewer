/**
 * What the local database needs to know about each table of the site: the column a row is found by,
 * and the defaults the online database would fill in (same as supabase/schema.sql).
 */

export type Row = Record<string, unknown>;

/** The key column of each table (id everywhere, except the one-row-per-user tables). */
const KEYS: Record<string, string> = {
  user_settings: 'user_id',
  user_storage: 'user_id',
  app_admins: 'user_id',
  app_config: 'key',
};

export function keyOf(table: string): string {
  return KEYS[table] ?? 'id';
}

/** The tables copied to the local folder, in the order their links need when they go back online. */
export const LOCAL_TABLES = [
  'accounts',
  'statements',
  'nav_series',
  'holdings_series',
  'twr_series',
  'user_settings',
  'backtest_portfolios',
  'backtest_runs',
] as const;

const NOW_COLUMNS: Record<string, string[]> = {
  accounts: ['created_at', 'updated_at'],
  statements: ['imported_at'],
  nav_series: ['imported_at'],
  holdings_series: ['imported_at'],
  twr_series: ['imported_at'],
  user_settings: ['updated_at'],
  backtest_portfolios: ['created_at', 'updated_at'],
  backtest_runs: ['created_at'],
};

const DEFAULTS: Record<string, Row> = {
  accounts: { notes: '' },
  statements: { account_alias: '', base_currency: 'USD', starting_nav: 0, ending_nav: 0, twrr: 0, cash_flows: [], daily_events: [] },
  nav_series: { account_alias: '', base_currency: 'CAD', points: [], cash_flows: [] },
  holdings_series: { base_currency: 'CAD', symbols: [], days: [], trades: [] },
  twr_series: { account_alias: '', base_currency: 'CAD', twrr: 0, points: [] },
  user_settings: { default_benchmark: 'SPY' },
  backtest_portfolios: { folder: '' },
  backtest_runs: { label: '', engine: 'local', engine_version: '', summary: [], warnings: [], pinned: false },
};

function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // Fallback for very old runtimes: a version-4 UUID from Math.random (local use only).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** A new row as the online database would store it: its id, its timestamps and the column defaults. */
export function withDefaults(table: string, row: Row, now = new Date().toISOString()): Row {
  const out: Row = { ...(DEFAULTS[table] ?? {}) };
  for (const col of NOW_COLUMNS[table] ?? []) out[col] = now;
  Object.assign(out, row);
  const key = keyOf(table);
  if (key === 'id' && (out.id === undefined || out.id === null || out.id === '')) out.id = newId();
  return out;
}

/** The timestamp an online trigger would refresh on every update. */
export function touchOnUpdate(table: string, patch: Row, now = new Date().toISOString()): Row {
  if ((NOW_COLUMNS[table] ?? []).includes('updated_at') && patch.updated_at === undefined) return { ...patch, updated_at: now };
  return patch;
}
