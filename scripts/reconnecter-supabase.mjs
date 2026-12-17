// Rebranche le site sur un projet Supabase neuf et y renvoie tout ce que contient le dossier local.
//
//   node scripts/reconnecter-supabase.mjs --courriel ton@courriel.com [--dossier <dossier de données du moteur>] [--essai]
//
// Avant : le projet Supabase existe, ses variables sont dans .env.local (DATABASE_URL en mode « Session »,
// port 5432, NEXT_PUBLIC_SUPABASE_URL et la clé publique), et tu t'es inscrit une fois sur le site avec ce
// courriel (le compte doit exister pour qu'on lui rattache les données).
//
// Le script, dans l'ordre :
//   1. crée toutes les tables, fonctions et règles (les 4 fichiers de supabase/, sans risque à refaire) ;
//   2. trouve ton nouveau compte par son courriel ;
//   3. renvoie chaque table du dossier local (db/<ancien compte>/*.json) vers Supabase, rattachée au
//      nouveau compte (une ligne déjà présente prend les valeurs du dossier) ;
//   4. renomme dans le dossier local les sous-dossiers de l'ancien compte au nom du nouveau, pour que
//      backtests, relevés et configurations restent visibles.
// --essai : montre ce qui serait fait, sans rien écrire.

import { existsSync, readdirSync, readFileSync, renameSync, statSync } from 'fs';
import { join, resolve } from 'path';
import pg from 'pg';

const SQL_FILES = ['schema.sql', 'storage_admin.sql', 'data-governance.sql', 'holdings-usage.sql'];
// Même ordre que src/lib/local-db/tables.ts : les comptes avant ce qui y est rattaché.
const TABLES = ['accounts', 'statements', 'nav_series', 'holdings_series', 'twr_series', 'user_settings', 'backtest_portfolios', 'backtest_runs'];
const KEYS = { user_settings: 'user_id' };
// Les sous-dossiers du dossier de données qui portent l'identifiant du compte.
const USER_DIRS = ['db', 'backtests', 'ibkr', 'montecarlo_runs'];

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const dryRun = process.argv.includes('--essai');
const email = arg('--courriel');

const root = process.cwd();
const envFile = join(root, '.env.local');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function stop(message) {
  console.error(`\nArrêt : ${message}\n`);
  process.exit(1);
}

if (!email) stop('indique ton courriel : --courriel ton@courriel.com');
const dbUrl = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!dbUrl) stop('DATABASE_URL manque dans .env.local (Supabase › Connect › Session pooler, port 5432).');
if (/:6543\//.test(dbUrl) && !process.env.DIRECT_URL) {
  console.warn('Attention : DATABASE_URL vise le port 6543 (mode Transaction). Pour la création des tables, le mode Session (5432) est plus sûr.');
}

// Même dossier par défaut que le moteur (run_engine.py) : %LOCALAPPDATA%\MomentumBacktester\engine.
const defaultHome = join(process.env.LOCALAPPDATA || join(process.env.HOME || process.env.USERPROFILE || '.', 'AppData', 'Local'), 'MomentumBacktester', 'engine');
const home = resolve(arg('--dossier') || process.env.ENGINE_HOME || defaultHome);
const dbRoot = join(home, 'db');
if (!existsSync(dbRoot)) stop(`aucune base locale dans ${dbRoot}. Indique le dossier de données du moteur avec --dossier.`);
const owners = readdirSync(dbRoot).filter((n) => statSync(join(dbRoot, n)).isDirectory());
const oldId = process.env.NEXT_PUBLIC_IBKR_LOCAL_USER_ID || (owners.length === 1 ? owners[0] : undefined);
if (!oldId) stop(`plusieurs comptes dans ${dbRoot} (${owners.join(', ')}) : mets le tien dans NEXT_PUBLIC_IBKR_LOCAL_USER_ID.`);

const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  // 1. Structure.
  if (dryRun) {
    console.log(`[essai] appliquerait : ${SQL_FILES.join(', ')}`);
  } else {
    for (const f of SQL_FILES) {
      await client.query(readFileSync(join(root, 'supabase', f), 'utf8'));
      console.log(`Structure : ${f} appliqué`);
    }
  }

  // 2. Le nouveau compte.
  const who = await client.query('select id from auth.users where lower(email) = lower($1)', [email]);
  if (!who.rows.length) stop(`aucun compte ${email} dans ce projet. Inscris-toi d'abord sur le site, puis relance.`);
  const newId = who.rows[0].id;
  console.log(`Compte : ${email} → ${newId} (ancien : ${oldId})`);

  // 3. Les données.
  const report = [];
  if (!dryRun) await client.query('begin');
  for (const table of TABLES) {
    const file = join(dbRoot, oldId, `${table}.json`);
    if (!existsSync(file)) {
      report.push([table, 0, 'pas de copie locale']);
      continue;
    }
    const rows = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) stop(`${file} n'est pas une liste de lignes.`);
    const cols = await client.query(
      `select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = $1`,
      [table],
    );
    const types = new Map(cols.rows.map((c) => [c.column_name, c.data_type]));
    const key = KEYS[table] ?? 'id';
    let sent = 0;
    for (const raw of rows) {
      const row = { ...raw, user_id: newId };
      const names = Object.keys(row).filter((c) => types.has(c));
      const values = names.map((c) => {
        const v = row[c];
        const t = types.get(c);
        if (v === null || v === undefined) return null;
        if (t === 'jsonb' || t === 'json') return JSON.stringify(v);
        return v; // les tableaux (text[]) passent tels quels, le reste aussi
      });
      const placeholders = names.map((_, i) => `$${i + 1}`).join(', ');
      // Le dossier local fait foi : une ligne déjà créée en ligne (ex. les réglages, créés à la première
      // visite après l'inscription) prend les valeurs du dossier.
      const updates = names.filter((n) => n !== key).map((n) => `"${n}" = excluded."${n}"`).join(', ');
      const conflict = updates ? `do update set ${updates}` : 'do nothing';
      const sql = `insert into public.${table} (${names.map((n) => `"${n}"`).join(', ')}) values (${placeholders}) on conflict ("${key}") ${conflict}`;
      if (!dryRun) {
        const r = await client.query(sql, values);
        sent += r.rowCount ?? 0;
      } else {
        sent += 1;
      }
    }
    report.push([table, rows.length, dryRun ? `${sent} à envoyer` : `${sent} envoyées`]);
  }
  if (!dryRun) await client.query('commit');
  console.log('\nDonnées :');
  for (const [t, n, note] of report) console.log(`  ${t.padEnd(20)} ${String(n).padStart(6)} dans le dossier, ${note}`);

  // 4. Le dossier local au nom du nouveau compte.
  if (oldId !== newId) {
    for (const d of USER_DIRS) {
      const from = join(home, d, oldId);
      const to = join(home, d, newId);
      if (!existsSync(from)) continue;
      if (existsSync(to)) {
        console.warn(`  ${d}\\${newId} existe déjà : ${d}\\${oldId} est laissé tel quel, à fusionner à la main.`);
        continue;
      }
      if (dryRun) console.log(`[essai] renommerait ${from} → ${to}`);
      else renameSync(from, to);
    }
    const cfgFrom = join(home, 'configs', `${oldId}.json`);
    const cfgTo = join(home, 'configs', `${newId}.json`);
    if (existsSync(cfgFrom) && !existsSync(cfgTo)) {
      if (dryRun) console.log(`[essai] renommerait ${cfgFrom} → ${cfgTo}`);
      else renameSync(cfgFrom, cfgTo);
    }
  }
  console.log(dryRun ? '\nEssai terminé : rien n\'a été écrit.' : '\nTerminé. Retire NEXT_PUBLIC_IBKR_LOCAL_USER_ID de .env.local et relance le site.');
} catch (e) {
  if (!dryRun) await client.query('rollback').catch(() => {});
  stop(e instanceof Error ? e.message : String(e));
} finally {
  await client.end();
}
