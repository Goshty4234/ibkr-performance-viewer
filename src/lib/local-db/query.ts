/**
 * A small stand-in for the Supabase query builder, over the local database of the engine. It covers
 * exactly what the site uses (select, insert, update, upsert, delete, the filters eq/neq/in/is/not/
 * lt/lte/gt/gte/overlaps, order, limit, range, single, maybeSingle, count) and answers with the same
 * { data, error, count } shape, so the calling code does not change. The tables are small (a few MB
 * for one person), so a query reads the table whole and filters here.
 */

import { keyOf, touchOnUpdate, withDefaults, type Row } from './tables';

/** How the builder reaches the stored rows: the engine directly (server) or through the site (browser). */
export interface LocalTransport {
  rows(table: string): Promise<Row[]>;
  upsert(table: string, rows: Row[], key: string): Promise<Row[]>;
  remove(table: string, keys: unknown[], key: string): Promise<number>;
}

export interface LocalError {
  message: string;
  code: string;
  details: string;
  hint: string;
}

export interface LocalResult<T = unknown> {
  data: T | null;
  error: LocalError | null;
  count: number | null;
  status: number;
  statusText: string;
}

type Filter = (r: Row) => boolean;
type Action = 'select' | 'insert' | 'update' | 'upsert' | 'delete';

function err(message: string, code = 'LOCAL'): LocalError {
  return { message, code, details: '', hint: '' };
}

/** Values compare like Postgres would for the types the site stores (text, numbers, ISO dates, booleans). */
function cmp(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b))) return a - Number(b);
  if (typeof a === 'string' && typeof b === 'number' && a.trim() !== '' && !Number.isNaN(Number(a))) return Number(a) - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

/** « id,label , created_at » → the column names; « * » or nothing → every column. */
function parseColumns(columns: string | undefined): string[] | null {
  const c = (columns ?? '*').trim();
  if (c === '' || c === '*') return null;
  const out: string[] = [];
  for (const part of c.split(',')) {
    const name = part.trim();
    if (name === '*') return null;
    if (name) out.push(name);
  }
  return out;
}

function pick(row: Row, cols: string[] | null): Row {
  if (!cols) return { ...row };
  const out: Row = {};
  for (const c of cols) out[c] = row[c] === undefined ? null : row[c];
  return out;
}

export class LocalQuery<T = unknown> implements PromiseLike<LocalResult<T>> {
  private action: Action = 'select';
  private payload: Row[] = [];
  private patch: Row = {};
  private upsertKey: string;
  private filters: Filter[] = [];
  private orders: { col: string; asc: boolean; nullsFirst: boolean }[] = [];
  private max: number | null = null;
  private offset = 0;
  private columns: string[] | null = null;
  private returning = false;
  private one: 'single' | 'maybe' | null = null;
  private countWanted = false;
  private headOnly = false;

  constructor(
    private readonly transport: LocalTransport,
    private readonly table: string,
  ) {
    this.upsertKey = keyOf(table);
  }

  // ---- actions --------------------------------------------------------------------------------
  select(columns?: string, opts?: { count?: string; head?: boolean }): this {
    if (this.action === 'select') {
      this.columns = parseColumns(columns);
      this.countWanted = !!opts?.count;
      this.headOnly = !!opts?.head;
    } else {
      // insert(...).select() / update(...).select(): give back the written rows.
      this.returning = true;
      this.columns = parseColumns(columns);
    }
    return this;
  }

  insert(rows: Row | Row[]): this {
    this.action = 'insert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }

  upsert(rows: Row | Row[], opts?: { onConflict?: string }): this {
    this.action = 'upsert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    if (opts?.onConflict) this.upsertKey = opts.onConflict.split(',')[0].trim();
    return this;
  }

  update(patch: Row): this {
    this.action = 'update';
    this.patch = patch;
    return this;
  }

  delete(): this {
    this.action = 'delete';
    return this;
  }

  // ---- filters --------------------------------------------------------------------------------
  eq(col: string, value: unknown): this {
    this.filters.push((r) => same(r[col], value));
    return this;
  }

  neq(col: string, value: unknown): this {
    this.filters.push((r) => !same(r[col], value));
    return this;
  }

  in(col: string, values: unknown[]): this {
    this.filters.push((r) => values.some((v) => same(r[col], v)));
    return this;
  }

  is(col: string, value: null | boolean): this {
    this.filters.push((r) => (value === null ? r[col] === null || r[col] === undefined : r[col] === value));
    return this;
  }

  not(col: string, op: string, value: unknown): this {
    const inner = new LocalQuery(this.transport, this.table);
    const method = (inner as unknown as Record<string, (c: string, v: unknown) => unknown>)[op];
    if (typeof method !== 'function') throw new Error(`Filtre local non pris en charge : not.${op}`);
    method.call(inner, col, value);
    const test = inner.filters[0];
    this.filters.push((r) => !test(r));
    return this;
  }

  lt(col: string, value: unknown): this {
    this.filters.push((r) => r[col] !== null && r[col] !== undefined && cmp(r[col], value) < 0);
    return this;
  }

  lte(col: string, value: unknown): this {
    this.filters.push((r) => r[col] !== null && r[col] !== undefined && cmp(r[col], value) <= 0);
    return this;
  }

  gt(col: string, value: unknown): this {
    this.filters.push((r) => r[col] !== null && r[col] !== undefined && cmp(r[col], value) > 0);
    return this;
  }

  gte(col: string, value: unknown): this {
    this.filters.push((r) => r[col] !== null && r[col] !== undefined && cmp(r[col], value) >= 0);
    return this;
  }

  overlaps(col: string, values: unknown[]): this {
    this.filters.push((r) => Array.isArray(r[col]) && (r[col] as unknown[]).some((x) => values.some((v) => same(x, v))));
    return this;
  }

  match(query: Row): this {
    for (const [k, v] of Object.entries(query)) this.eq(k, v);
    return this;
  }

  // ---- shaping --------------------------------------------------------------------------------
  order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }): this {
    const asc = opts?.ascending ?? true;
    this.orders.push({ col, asc, nullsFirst: opts?.nullsFirst ?? !asc });
    return this;
  }

  limit(n: number): this {
    this.max = n;
    return this;
  }

  range(from: number, to: number): this {
    this.offset = from;
    this.max = to - from + 1;
    return this;
  }

  single(): this {
    this.one = 'single';
    return this;
  }

  maybeSingle(): this {
    this.one = 'maybe';
    return this;
  }

  // ---- running --------------------------------------------------------------------------------
  then<R1 = LocalResult<T>, R2 = never>(
    onfulfilled?: ((value: LocalResult<T>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.run().then(onfulfilled, onrejected);
  }

  private matches(rows: Row[]): Row[] {
    return rows.filter((r) => this.filters.every((f) => f(r)));
  }

  private sorted(rows: Row[]): Row[] {
    if (!this.orders.length) return rows;
    return [...rows].sort((a, b) => {
      for (const o of this.orders) {
        const av = a[o.col];
        const bv = b[o.col];
        const an = av === null || av === undefined;
        const bn = bv === null || bv === undefined;
        if (an || bn) {
          if (an && bn) continue;
          return an === o.nullsFirst ? -1 : 1;
        }
        const c = cmp(av, bv);
        if (c !== 0) return o.asc ? c : -c;
      }
      return 0;
    });
  }

  private result(rows: Row[], count: number | null, status = 200): LocalResult<T> {
    let out: Row[] = rows.map((r) => pick(r, this.columns));
    if (this.one) {
      if (out.length > 1) return { data: null, error: err('JSON object requested, multiple (or no) rows returned', 'PGRST116'), count, status: 406, statusText: 'Not Acceptable' };
      if (out.length === 0) {
        if (this.one === 'maybe') return { data: null, error: null, count, status, statusText: 'OK' };
        return { data: null, error: err('JSON object requested, multiple (or no) rows returned', 'PGRST116'), count, status: 406, statusText: 'Not Acceptable' };
      }
      return { data: out[0] as T, error: null, count, status, statusText: 'OK' };
    }
    if (this.headOnly) out = [];
    return { data: (this.headOnly ? null : out) as T, error: null, count, status, statusText: 'OK' };
  }

  private async run(): Promise<LocalResult<T>> {
    try {
      const key = keyOf(this.table);
      if (this.action === 'select') {
        const all = this.sorted(this.matches(await this.transport.rows(this.table)));
        const count = this.countWanted ? all.length : null;
        const end = this.max === null ? undefined : this.offset + this.max;
        return this.result(all.slice(this.offset, end), count);
      }
      if (this.action === 'insert') {
        const rows = this.payload.map((r) => withDefaults(this.table, r));
        const existing = new Set((await this.transport.rows(this.table)).map((r) => String(r[key])));
        const clash = rows.find((r) => r[key] !== undefined && existing.has(String(r[key])));
        if (clash) return { data: null, error: err(`duplicate key value violates unique constraint (${key})`, '23505'), count: null, status: 409, statusText: 'Conflict' };
        const stored = await this.transport.upsert(this.table, rows, key);
        return this.returning ? this.result(stored, null, 201) : { data: null, error: null, count: null, status: 201, statusText: 'Created' };
      }
      if (this.action === 'upsert') {
        const current = await this.transport.rows(this.table);
        const known = new Set(current.map((r) => String(r[this.upsertKey])));
        const rows = this.payload.map((r) =>
          known.has(String(r[this.upsertKey])) ? touchOnUpdate(this.table, r) : withDefaults(this.table, r),
        );
        const stored = await this.transport.upsert(this.table, rows, this.upsertKey);
        return this.returning ? this.result(stored, null, 201) : { data: null, error: null, count: null, status: 201, statusText: 'Created' };
      }
      if (this.action === 'update') {
        const hit = this.matches(await this.transport.rows(this.table));
        if (!hit.length) return this.returning ? this.result([], null) : { data: null, error: null, count: null, status: 204, statusText: 'No Content' };
        const patch = touchOnUpdate(this.table, this.patch);
        const stored = await this.transport.upsert(this.table, hit.map((r) => ({ ...r, ...patch })), key);
        return this.returning ? this.result(stored, null) : { data: null, error: null, count: null, status: 204, statusText: 'No Content' };
      }
      // delete
      const hit = this.matches(await this.transport.rows(this.table));
      if (hit.length) await this.transport.remove(this.table, hit.map((r) => r[key]), key);
      return this.returning ? this.result(hit, null) : { data: null, error: null, count: null, status: 204, statusText: 'No Content' };
    } catch (e) {
      return { data: null, error: err(e instanceof Error ? e.message : String(e)), count: null, status: 500, statusText: 'Local error' };
    }
  }
}
