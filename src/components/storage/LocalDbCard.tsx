'use client';

import { useEffect, useState } from 'react';
import { isLocalMode } from '@/lib/local-db/mode';
import { mirrorTablesNow, type MirrorReport } from '@/lib/local-db/mirror-tables';
import { useEngineStore } from '@/lib/engine/store';
import styles from './Storage.module.css';

const LABELS: Record<string, string> = {
  accounts: 'Comptes IBKR',
  statements: 'Relevés',
  nav_series: 'Séries de valeur',
  holdings_series: 'Positions',
  twr_series: 'Séries TWR',
  user_settings: 'Réglages',
  backtest_portfolios: 'Portfolios enregistrés',
  backtest_runs: 'Backtests enregistrés',
};

function lastReport(): MirrorReport | null {
  try {
    const raw = window.localStorage.getItem('ibkr-local-db-mirror');
    return raw ? (JSON.parse(raw) as MirrorReport) : null;
  } catch {
    return null;
  }
}

/** The local database: in local mode, where the data lives; online, the latest full copy to this PC. */
export default function LocalDbCard() {
  const { status, engine } = useEngineStore();
  const [report, setReport] = useState<MirrorReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const local = isLocalMode();

  useEffect(() => setReport(lastReport()), []);

  const recent = !!engine && engine.kind === 'local' && (engine.health.api ?? 0) >= 11;

  async function copyNow() {
    setBusy(true);
    setErr(null);
    try {
      const r = await mirrorTablesNow();
      if (!r) setErr('Copie impossible : le moteur local doit être lancé (version récente).');
      else setReport(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`card ${styles.section}`}>
      <h2 className={styles.sectionTitle}>Base locale · tes données sur ce PC</h2>
      {local ? (
        <p className={styles.muted} style={{ marginTop: 0 }}>
          Mode local : aucune base en ligne n’est branchée. Comptes, relevés, réglages et backtests enregistrés sont lus et écrits dans le
          dossier du moteur (sous-dossier <code>db</code>). Le moteur doit être lancé pour que le site fonctionne.
        </p>
      ) : (
        <>
          <p className={styles.muted} style={{ marginTop: 0 }}>
            Une copie complète de tes tables en ligne est gardée dans le dossier du moteur (sous-dossier <code>db</code>), refaite toute
            seule quand le moteur tourne. Avec elle, le site marche sur ce PC même sans base en ligne.
          </p>
          {report ? (
            <>
              <p className={styles.faint}>Dernière copie : {new Date(report.at).toLocaleString('fr-CA')}</p>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <tbody>
                    {Object.entries(report.tables).map(([t, n]) => (
                      <tr key={t}>
                        <td>{LABELS[t] ?? t}</td>
                        <td className={styles.num}>{n.toLocaleString('fr-CA')} lignes</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {report.failed.length > 0 && (
                <p className={`${styles.note} ${styles.noteErr}`}>
                  Pas copié : {report.failed.map((t) => LABELS[t] ?? t).join(', ')}. La copie précédente de ces tables est gardée.
                </p>
              )}
            </>
          ) : (
            <p className={styles.faint}>Aucune copie encore sur ce PC.</p>
          )}
          <div className={styles.actions}>
            <button className="btn btn-secondary btn-sm" onClick={() => void copyNow()} disabled={busy || status !== 'ready' || !recent}>
              {busy ? 'Copie…' : 'Copier maintenant'}
            </button>
            {status === 'ready' && !recent && <span className={styles.faint}>Il faut le moteur local à jour.</span>}
          </div>
          {err && <p className={`${styles.note} ${styles.noteErr}`}>{err}</p>}
        </>
      )}
    </section>
  );
}
