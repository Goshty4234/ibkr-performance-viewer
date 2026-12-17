import { NextRequest, NextResponse } from 'next/server';
import { isLocalMode, localHostAllowed } from '@/lib/local-db/mode';
import { localOwner, serverTransport } from '@/lib/local-db/engine-server';
import type { Row } from '@/lib/local-db/tables';

/**
 * Relay between the browser and the engine's local database, in local mode only:
 *   GET  /api/local-db/me                    the owner ({ id, email })
 *   GET  /api/local-db/t/<table>             rows
 *   POST /api/local-db/t/<table>/upsert      { rows, key } -> stored rows
 *   POST /api/local-db/t/<table>/delete      { keys, key } -> count
 * Online (a Supabase project configured), this route does not exist.
 */

const TABLE = /^[a-z][a-z0-9_]{0,39}$/;

function refuse(): NextResponse | null {
  return isLocalMode() ? null : NextResponse.json({ error: 'Mode local désactivé.' }, { status: 404 });
}

function fail(e: unknown, status = 503): NextResponse {
  return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status });
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(request: NextRequest, ctx: Ctx) {
  const no = refuse();
  if (no) return no;
  if (!localHostAllowed(request.headers.get('host'))) return fail('Réservé à cet ordinateur.', 403);
  const { path } = await ctx.params;
  try {
    if (path.length === 1 && path[0] === 'me') return NextResponse.json(await localOwner());
    if (path.length === 2 && path[0] === 't' && TABLE.test(path[1])) {
      return NextResponse.json({ rows: await serverTransport().rows(path[1]) });
    }
  } catch (e) {
    return fail(e);
  }
  return fail('Introuvable', 404);
}

export async function POST(request: NextRequest, ctx: Ctx) {
  const no = refuse();
  if (no) return no;
  if (!localHostAllowed(request.headers.get('host'))) return fail('Réservé à cet ordinateur.', 403);
  const { path } = await ctx.params;
  if (path.length !== 3 || path[0] !== 't' || !TABLE.test(path[1])) return fail('Introuvable', 404);
  let body: { rows?: Row[]; keys?: unknown[]; key?: string };
  try {
    body = await request.json();
  } catch {
    return fail('JSON invalide', 400);
  }
  const key = typeof body.key === 'string' ? body.key : 'id';
  try {
    if (path[2] === 'upsert' && Array.isArray(body.rows)) {
      return NextResponse.json({ rows: await serverTransport().upsert(path[1], body.rows, key) });
    }
    if (path[2] === 'delete' && Array.isArray(body.keys)) {
      return NextResponse.json({ deleted: await serverTransport().remove(path[1], body.keys, key) });
    }
  } catch (e) {
    return fail(e);
  }
  return fail('Requête invalide', 400);
}
