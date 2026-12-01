/** Book held on a chosen date, compared with today's target. */

import type { AllocationTable } from '@/lib/engine/types';

/** Ignore leftovers below 0.1 % of the book. */
const HELD_PCT = 0.1;

export interface ExitedHolding {
  ticker: string;
  /** Allocation on the reference date, in percent. */
  prevPct: number;
}

export interface ReferenceBook {
  /** Trading session actually used. Null when the history is not loaded. */
  date: string | null;
  /** Ticker → allocation percent that session. Cash is excluded. */
  held: Map<string, number>;
}

/** Stored weights are fractions (0–1) or, in older payloads, already percents. */
function percentScale(weights: Record<string, (number | null)[]>): number {
  for (const series of Object.values(weights)) {
    for (const v of series) {
      if (v != null && v > 1.5) return 1;
    }
  }
  return 100;
}

/**
 * Session to read. An exact date wins. Otherwise the first session on or after
 * the request (the 1st of a month often falls on a weekend; the rebalance runs
 * the next open day). If the request is past the history, the last session.
 */
export function bookDate(dates: readonly string[], requested: string | null): string | null {
  if (!dates.length) return null;
  if (!requested) return dates[dates.length - 1];
  if (dates.includes(requested)) return requested;
  const after = dates.find((d) => d >= requested);
  return after ?? dates[dates.length - 1];
}

/** Holdings of the backtest at `requested` (snapped to a trading session). */
export function referenceBook(
  allocations: { dates: string[]; weights: Record<string, (number | null)[]> } | null | undefined,
  requested: string | null,
): ReferenceBook {
  if (!allocations?.dates.length) return { date: null, held: new Map() };
  const date = bookDate(allocations.dates, requested);
  if (!date) return { date: null, held: new Map() };
  const i = allocations.dates.indexOf(date);
  const scale = percentScale(allocations.weights);
  const heldMin = HELD_PCT / scale;
  const held = new Map<string, number>();
  for (const [ticker, series] of Object.entries(allocations.weights)) {
    if (!ticker || ticker === 'CASH') continue;
    const w = series[i];
    if (w != null && w > heldMin) held.set(ticker, w * scale);
  }
  return { date, held };
}

/**
 * Shares held on the reference date, scaled to the user's portfolio. The backtest holds `shares` after each
 * rebalance; a portfolio that copies it with `scale` times the money (my value / the backtest's value) holds
 * `scale` times those shares. The snapshot used is the last one on or before the reference session.
 */
export function heldSharesAt(
  holdings: { dates: string[]; tickers: string[]; shares: (number | null)[][] } | null | undefined,
  session: string | null,
  scale: number,
): Map<string, number> | null {
  if (!holdings?.dates.length || !session || !(scale > 0) || !Number.isFinite(scale)) return null;
  let at = -1;
  for (let i = 0; i < holdings.dates.length; i++) {
    if (holdings.dates[i] <= session) at = i;
    else break;
  }
  if (at < 0) return null;
  const row = holdings.shares[at] ?? [];
  const out = new Map<string, number>();
  holdings.tickers.forEach((t, j) => {
    const v = row[j];
    if (t && t !== 'CASH' && typeof v === 'number' && Number.isFinite(v) && v > 0) out.set(t, v * scale);
  });
  return out;
}

/**
 * The book held on the reference date, laid out like today's target table (same columns), for the user's money.
 * Weights come from the backtest's allocation that session; shares and values from its holdings snapshot, scaled.
 */
export function bookTable(
  holdings: { dates: string[]; tickers: string[]; shares: (number | null)[][]; values: (number | null)[][] } | null | undefined,
  session: string | null,
  scale: number,
  weights: ReadonlyMap<string, number>,
): AllocationTable | null {
  if (!holdings?.dates.length || !session || !(scale > 0) || !Number.isFinite(scale)) return null;
  let at = -1;
  for (let i = 0; i < holdings.dates.length; i++) {
    if (holdings.dates[i] <= session) at = i;
    else break;
  }
  if (at < 0) return null;
  const shares = holdings.shares[at] ?? [];
  const values = holdings.values[at] ?? [];
  const rows: AllocationTable['rows'] = [];
  holdings.tickers.forEach((t, j) => {
    const n = shares[j];
    const v = values[j];
    if (!t || t === 'CASH' || typeof n !== 'number' || !(n > 0) || typeof v !== 'number' || !Number.isFinite(v)) return;
    rows.push({ ticker: t, alloc_pct: weights.get(t) ?? 0, price: v / n, shares: n * scale, value: v * scale, pct: 0 });
  });
  const total = rows.reduce((s, r) => s + r.value, 0);
  for (const r of rows) r.pct = total > 0 ? (r.value / total) * 100 : 0;
  rows.sort((a, b) => b.value - a.value);
  return { rows, total: { alloc_pct: rows.reduce((s, r) => s + r.alloc_pct, 0), value: total, pct: total > 0 ? 100 : 0 }, cash_shown: false };
}

/** Names held on the reference date that are absent from today's target. */
export function exitsFromBook(held: ReadonlyMap<string, number>, current: ReadonlySet<string>): ExitedHolding[] {
  const out: ExitedHolding[] = [];
  for (const [ticker, prevPct] of held) {
    if (!current.has(ticker)) out.push({ ticker, prevPct });
  }
  out.sort((a, b) => b.prevPct - a.prevPct || a.ticker.localeCompare(b.ticker));
  return out;
}
