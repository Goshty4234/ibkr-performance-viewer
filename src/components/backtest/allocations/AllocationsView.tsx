'use client';

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { bookTable, exitsFromBook, heldSharesAt, referenceBook } from '@/lib/backtest/allocation-exits';
import { supplementReturns } from '@/lib/backtest/returns-rows';
import { allocationWindow } from '@/lib/backtest/allocation-window';
import { isGuest } from '@/lib/guest';
import { aiContext, downloadJson, useAllocationAnalysis } from '@/lib/backtest/allocations';
import { latestRun, loadLatestOnce, loadRun } from '@/lib/backtest/history';
import { okSummaries } from '@/lib/backtest/result-data';
import { isActive, useBacktestStore } from '@/lib/backtest/store';
import { FREQUENCY_LABELS, nextRebalance, previousRebalance, rebalanceProgress } from '@/lib/backtest/timer';
import { usePortfolioDetail } from '@/lib/backtest/use-detail';
import { SERIES_PALETTE } from '@/lib/chart-series';
import { useEngineStore } from '@/lib/engine/store';
import type { BenchmarkRow, FundamentalsReport, PieSlices, PortfolioSummaryOk, ReturnsRow, TimerInfo } from '@/lib/engine/types';
import DataGrid from '../grid/DataGrid';
import { SortableTh, type SortValue, useTableSort } from '../SortableTh';
import { AllocationHistorySection } from '../results/PortfolioTab';
import { AllocTable, Pie, PurchaseCalculator } from '../results/TodayTab';
import { money, num, pct } from '../results/format';
import { FUND_TABS, type FundTab, fundColumns, peColor } from './columns';
import ValueControl, { rescaleReport, rescaleTable, useMyValue } from './ValueControl';
import styles from './Allocations.module.css';

type Tone = 'good' | 'fair' | 'warn' | 'bad' | 'neutral';

const SECTIONS = [
  { id: 'alloc-today', label: 'Cible du jour' },
  { id: 'alloc-returns', label: 'Rendements' },
  { id: 'alloc-fundamentals', label: 'Fondamentaux' },
  { id: 'alloc-risk', label: 'Risque & valorisation' },
  { id: 'alloc-composition', label: 'Composition' },
  { id: 'alloc-benchmarks', label: 'Benchmarks' },
  { id: 'alloc-history', label: 'Historique' },
];

function betaRating(b: number): [string, Tone] {
  if (b < 0.8) return ['Risque faible', 'good'];
  if (b < 1.2) return ['Risque équilibré', 'good'];
  if (b < 1.5) return ['Risque modéré', 'warn'];
  return ['Risque élevé', 'bad'];
}

function peRating(pe: number): [string, Tone] {
  if (pe < 15) return ['Sous-évalué', 'good'];
  if (pe < 25) return ['Juste valeur', 'fair'];
  if (pe < 35) return ['Cher', 'warn'];
  return ['Surévalué', 'bad'];
}

function yieldRating(y: number): [string, Tone] {
  if (y > 5) return ['Rendement très élevé', 'good'];
  if (y > 3) return ['Bon rendement', 'good'];
  if (y > 1.5) return ['Rendement modéré', 'fair'];
  return ['Rendement faible', 'neutral'];
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

// ---- small building blocks -------------------------------------------------------------

function Section({ id, title, sub, actions, children }: { id: string; title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={styles.section}>
      <div className={styles.sectionHead}>
        <div>
          <h2 className={styles.sectionTitle}>{title}</h2>
          {sub && <div className={styles.sectionSub}>{sub}</div>}
        </div>
        {actions && <div className={styles.sectionActions}>{actions}</div>}
      </div>
      {children}
    </section>
  );
}

function Kpi({ label, value, hint, tone = 'neutral', children }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; children?: ReactNode }) {
  return (
    <div className={`${styles.kpi} ${styles[`tone_${tone}`]}`}>
      <span className={styles.kpiLabel}>{label}</span>
      <strong className={styles.kpiValue}>{value}</strong>
      {hint && <span className={styles.kpiHint}>{hint}</span>}
      {children}
    </div>
  );
}

function Skeleton({ height = 160 }: { height?: number }) {
  return <div className={styles.skeleton} style={{ height }} />;
}

function useNow(periodMs: number) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), periodMs);
    return () => clearInterval(t);
  }, [periodMs]);
  return now;
}

function compactUntil(ms: number): string {
  if (ms <= 0) return 'Aujourd’hui';
  const min = Math.floor(ms / 60_000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  if (d > 0) return `${d} j ${h} h`;
  return h > 0 ? `${h} h ${min % 60} min` : `${min % 60} min`;
}

function TimerKpi({ timer }: { timer: TimerInfo | null }) {
  const now = useNow(30_000);
  if (!timer) return <Kpi label="Prochain rebalancement" value="—" hint="Aucun calendrier" />;
  const next = nextRebalance(timer.frequency, timer.last_rebalance, now);
  const progress = next && timer.last_rebalance ? rebalanceProgress(timer.frequency, timer.last_rebalance, next.at, now) : null;
  return (
    <Kpi
      label="Prochain rebalancement"
      value={next ? compactUntil(next.msUntil) : 'Aucun'}
      hint={next ? `${next.date.toLocaleDateString('fr-CA')} · ${FREQUENCY_LABELS[timer.frequency] ?? timer.frequency}` : FREQUENCY_LABELS[timer.frequency] ?? timer.frequency}
      tone="neutral"
    >
      {progress !== null && (
        <div
          className={styles.rebalBar}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          title={`Dernier rebalancement le ${timer.last_rebalance} · ${(progress * 100).toFixed(1)} % de la période écoulée`}
        >
          <span style={{ width: `${progress * 100}%` }} />
        </div>
      )}
    </Kpi>
  );
}

// ---- sections --------------------------------------------------------------------------

function FundamentalsSection({ report, loading, name }: { report: FundamentalsReport | null; loading: boolean; name: string }) {
  const [tab, setTab] = useState<FundTab>('overview');
  const def = FUND_TABS.find((t) => t.id === tab)!;
  const columns = useMemo(() => fundColumns(def.fields), [def]);
  return (
    <Section
      id="alloc-fundamentals"
      title="Fondamentaux des positions"
      sub={report ? `Données Yahoo Finance au ${report.as_of} · ${report.rows.length} position${report.rows.length > 1 ? 's' : ''} · cache 24 h` : 'Données Yahoo Finance'}
    >
      <div className={styles.pills} role="tablist">
        {FUND_TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`${styles.pill} ${tab === t.id ? styles.pillOn : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {!report && loading ? (
        <Skeleton height={260} />
      ) : (
        <DataGrid
          columns={columns}
          rows={report?.rows ?? []}
          rowKey={(r) => r.ticker}
          rowHeight={34}
          maxHeight={560}
          initialSort={{ key: tab === 'overview' ? 'pct_of_portfolio' : 'ticker', dir: tab === 'overview' ? 'desc' : 'asc' }}
          csvName={`fondamentaux-${def.id}-${name}`}
          empty="Aucune donnée fondamentale (moteur hors ligne ou positions sans cotation)."
        />
      )}
    </Section>
  );
}

const WEIGHTED_GROUPS: { title: string; items: [string, string, 'ratio' | 'pct' | 'bn'][] }[] = [
  {
    title: 'Valorisation',
    items: [['pe', 'P/E', 'ratio'], ['forward_pe', 'P/E prévisionnel', 'ratio'], ['peg', 'PEG', 'ratio'], ['price_book', 'Cours / valeur comptable', 'ratio'],
      ['price_sales', 'Cours / ventes', 'ratio'], ['ev_ebitda', 'EV / EBITDA', 'ratio'], ['price_fcf', 'Cours / FCF', 'ratio'], ['fcf_yield', 'Rendement FCF', 'pct']],
  },
  {
    title: 'Rentabilité',
    items: [['roe', 'ROE', 'pct'], ['roa', 'ROA', 'pct'], ['roic', 'ROIC', 'pct'], ['profit_margin', 'Marge nette', 'pct'],
      ['operating_margin', 'Marge opérationnelle', 'pct'], ['gross_margin', 'Marge brute', 'pct']],
  },
  {
    title: 'Santé financière',
    items: [['debt_equity', 'Dette / capitaux propres', 'ratio'], ['current_ratio', 'Ratio courant', 'ratio'], ['quick_ratio', 'Ratio rapide', 'ratio'],
      ['interest_coverage', 'Couverture des intérêts', 'ratio']],
  },
  {
    title: 'Croissance & dividendes',
    items: [['revenue_growth', 'Croissance des revenus', 'pct'], ['earnings_growth', 'Croissance des bénéfices', 'pct'], ['eps_growth', 'Croissance du BPA', 'pct'],
      ['dividend_yield', 'Rendement du dividende', 'pct'], ['payout_ratio', 'Taux de distribution', 'pct'], ['dividend_growth_5y', 'Rendement moyen 5 ans', 'pct']],
  },
  {
    title: 'Taille & risque',
    items: [['market_cap_b', 'Capitalisation moyenne', 'bn'], ['enterprise_value_b', 'Valeur d’entreprise moyenne', 'bn'], ['beta', 'Bêta', 'ratio']],
  },
];

function fmtWeighted(v: number | null | undefined, kind: 'ratio' | 'pct' | 'bn'): string {
  if (!finite(v)) return 'N/A';
  return kind === 'pct' ? pct(v) : kind === 'bn' ? `$${v.toFixed(2)} B` : num(v);
}

function RiskSection({ report, loading }: { report: FundamentalsReport | null; loading: boolean }) {
  const w = report?.weighted ?? {};
  const beta = w.beta;
  const pe = w.pe;
  const fpe = w.forward_pe;
  const dy = w.dividend_yield;
  const cards: { label: string; rating: [string, Tone] | null; detail: string }[] = [
    { label: 'Niveau de risque', rating: finite(beta) ? betaRating(beta) : null, detail: `Bêta ${finite(beta) ? beta.toFixed(2) : 'N/A'}` },
    { label: 'Valorisation actuelle', rating: finite(pe) ? peRating(pe) : null, detail: `P/E ${finite(pe) ? pe.toFixed(2) : 'N/A'}` },
    { label: 'Valorisation prévisionnelle', rating: finite(fpe) ? peRating(fpe) : null, detail: `P/E prévisionnel ${finite(fpe) ? fpe.toFixed(2) : 'N/A'}` },
    { label: 'Dividendes', rating: finite(dy) ? yieldRating(dy) : null, detail: `Rendement ${finite(dy) ? pct(dy) : 'N/A'}` },
  ];
  const notes: { tone: Tone; title: string; text: string }[] = [];
  if (finite(beta)) {
    if (beta < 0.8) notes.push({ tone: 'good', title: 'Portefeuille peu risqué', text: `Bêta ${beta.toFixed(2)} : volatilité inférieure au marché.` });
    else if (beta < 1.2) notes.push({ tone: 'fair', title: 'Risque modéré', text: `Bêta ${beta.toFixed(2)} : volatilité proche de la moyenne du marché.` });
    else notes.push({ tone: 'warn', title: 'Portefeuille risqué', text: `Bêta ${beta.toFixed(2)} : volatilité supérieure au marché.` });
  }
  if (finite(pe)) {
    if (pe < 15) notes.push({ tone: 'good', title: 'Portefeuille sous-évalué', text: `P/E ${pe.toFixed(2)} : valorisations attractives.` });
    else if (pe < 25) notes.push({ tone: 'fair', title: 'Valorisation raisonnable', text: `P/E ${pe.toFixed(2)} : valorisations dans la norme.` });
    else notes.push({ tone: 'warn', title: 'Potentiellement surévalué', text: `P/E ${pe.toFixed(2)} : valorisations élevées.` });
  }

  return (
    <Section id="alloc-risk" title="Risque & valorisation" sub="Moyennes pondérées par le poids de chaque position (P/E et PEG hors (0, 1000], bêta hors [-5, 5] et ratios négatifs exclus)">
      {!report && loading ? (
        <Skeleton height={120} />
      ) : (
        <>
          <div className={styles.riskGrid}>
            {cards.map((c) => (
              <div key={c.label} className={`${styles.riskCard} ${styles[`tone_${c.rating?.[1] ?? 'neutral'}`]}`}>
                <span className={styles.riskLabel}>{c.label}</span>
                <strong className={styles.riskValue}>{c.rating?.[0] ?? 'N/A'}</strong>
                <span className={styles.riskDetail}>{c.detail}</span>
              </div>
            ))}
          </div>
          {notes.length > 0 && (
            <div className={styles.notes}>
              {notes.map((n) => (
                <div key={n.title} className={`${styles.note} ${styles[`tone_${n.tone}`]}`}>
                  <strong>{n.title}</strong> — {n.text}
                </div>
              ))}
            </div>
          )}
          <div className={styles.weightedGrid}>
            {WEIGHTED_GROUPS.map((g) => (
              <div key={g.title} className={styles.weightedGroup}>
                <div className={styles.weightedTitle}>{g.title}</div>
                {g.items.map(([key, label, kind]) => {
                  const v = w[key];
                  return (
                    <div key={key} className={styles.weightedRow}>
                      <span>{label}</span>
                      <strong style={key === 'pe' || key === 'forward_pe' ? peColor(v) : undefined} className={finite(v) ? '' : styles.faint}>
                        {fmtWeighted(v, kind)}
                      </strong>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </>
      )}
    </Section>
  );
}

function Breakdown({ title, data }: { title: string; data: [string, number][] }) {
  const slices = useMemo<PieSlices>(() => data.filter(([, v]) => v > 0), [data]);
  return (
    <div className={styles.breakdown}>
      <div className={styles.breakdownTitle}>{title}</div>
      <div className={styles.breakdownBody}>
        <Pie slices={slices} height={260} labels={false} />
        <div className={styles.barList}>
          {slices.map(([name, v], i) => (
            <div key={name} className={styles.barRow} title={`${name} : ${v.toFixed(2)}%`}>
              <span className={styles.barName}>
                <i style={{ background: SERIES_PALETTE[i % SERIES_PALETTE.length] }} />
                {name}
              </span>
              <span className={styles.barTrack}>
                <span style={{ width: `${Math.min(100, v)}%`, background: SERIES_PALETTE[i % SERIES_PALETTE.length] }} />
              </span>
              <span className={styles.barValue}>{v.toFixed(2)}%</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function CompositionSection({ report, loading }: { report: FundamentalsReport | null; loading: boolean }) {
  return (
    <Section id="alloc-composition" title="Composition" sub="Répartition de l’allocation cible par secteur et par industrie">
      {!report && loading ? (
        <Skeleton height={300} />
      ) : report ? (
        <div className={styles.twoCol}>
          <Breakdown title="Secteurs" data={report.sectors} />
          <Breakdown title="Industries" data={report.industries} />
        </div>
      ) : (
        <div className={styles.emptyLine}>Composition indisponible sans les fondamentaux.</div>
      )}
    </Section>
  );
}

const PERIOD_COLS: [keyof BenchmarkRow, string][] = [['1W', '1 sem.'], ['1M', '1 mois'], ['3M', '3 mois'], ['6M', '6 mois'], ['1Y', '1 an']];

function signed(v: number | null) {
  if (!finite(v)) return <span className={styles.faint}>N/A</span>;
  return <span style={{ color: v > 0 ? 'var(--green)' : v < 0 ? 'var(--red)' : undefined }}>{`${v > 0 ? '+' : ''}${v.toFixed(2)}%`}</span>;
}

const periodGetters = <R,>(): Record<string, (r: R) => SortValue> =>
  Object.fromEntries(PERIOD_COLS.map(([k]) => [k, (r: R) => (r as Record<string, unknown>)[k] as SortValue]));
const BENCH_SORT: Record<string, (r: BenchmarkRow) => SortValue> = {
  ticker: (r) => r.ticker, pe: (r) => r.pe, volatility: (r) => r.volatility, beta: (r) => r.beta, ...periodGetters<BenchmarkRow>(),
};
const benchPinned = (r: BenchmarkRow) => r.ticker === 'PORTFOLIO';
const RETURNS_SORT: Record<string, (r: ReturnsRow) => SortValue> = {
  ticker: (r) => r.ticker, name: (r) => (r as ReturnsRow & { name?: string }).name || null, weight: (r) => r.weight, momentum: (r) => r.momentum, beta: (r) => r.beta, volatility: (r) => r.volatility, ...periodGetters<ReturnsRow>(),
};
const returnsPinned = (r: ReturnsRow) => !!r.portfolio;
const NO_BENCH: BenchmarkRow[] = [];
const NO_RETURNS: ReturnsRow[] = [];

function BenchmarksSection({ rows, loading, name }: { rows: BenchmarkRow[] | null; loading: boolean; name: string }) {
  const { sorted, sort, toggle } = useTableSort(rows ?? NO_BENCH, BENCH_SORT, benchPinned);
  const th = { sort, onSort: toggle };
  return (
    <Section id="alloc-benchmarks" title="Comparaison aux benchmarks" sub="Rendements dividendes compris, à partir du prix et du dividende déjà en cache · volatilité annualisée sur 365 jours · bêta vs SPY (portefeuille : vs son benchmark)">
      {!rows && loading ? (
        <Skeleton height={300} />
      ) : rows?.length ? (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <SortableTh k="ticker" text {...th}>Ticker</SortableTh>
                <SortableTh k="pe" {...th}>P/E</SortableTh>
                {PERIOD_COLS.map(([k, l]) => <SortableTh key={l} k={k} {...th}>{l}</SortableTh>)}
                <SortableTh k="volatility" {...th}>Volatilité</SortableTh>
                <SortableTh k="beta" {...th}>Bêta</SortableTh>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.ticker} className={r.ticker === 'PORTFOLIO' ? styles.rowHighlight : ''}>
                  <td className={styles.tickerCell}>{r.ticker === 'PORTFOLIO' ? <>★ {name}</> : r.ticker}</td>
                  <td style={peColor(r.pe)}>{finite(r.pe) ? r.pe.toFixed(2) : <span className={styles.faint}>N/A</span>}</td>
                  {PERIOD_COLS.map(([k]) => <td key={k}>{signed(r[k] as number | null)}</td>)}
                  <td>{finite(r.volatility) ? `${r.volatility.toFixed(2)}%` : <span className={styles.faint}>N/A</span>}</td>
                  <td>{finite(r.beta) ? r.beta.toFixed(2) : <span className={styles.faint}>N/A</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={styles.emptyLine}>Comparaison indisponible.</div>
      )}
    </Section>
  );
}

function ReturnsSection({
  rows, loading, stale, name, names, open, onOpen,
}: {
  rows: ReturnsRow[] | null;
  loading: boolean;
  stale: boolean;
  name: string;
  names: Record<string, string>;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const na = <span className={styles.faint}>N/A</span>;
  const named = useMemo(() => (rows ?? NO_RETURNS).map((r) => ({ ...r, name: r.portfolio ? name : names[r.ticker] })), [rows, names, name]);
  const { sorted, sort, toggle } = useTableSort(named, RETURNS_SORT, returnsPinned);
  const th = { sort, onSort: toggle };
  const scored = rows?.filter((r) => !r.portfolio).length ?? 0;
  return (
    <section id="alloc-returns" className={styles.section}>
      <button type="button" className={styles.collapseHead} aria-expanded={open} onClick={() => onOpen(!open)}>
        <span className={styles.collapseMark}>{open ? '▾' : '▸'}</span>
        <span>
          <span className={styles.sectionTitle}>Rendements par position</span>
          <span className={styles.sectionSub}>
            {scored > 0 ? `${scored} sociétés notées au dernier calcul. ` : ''}
            Fermé par défaut. Le poids est la position en fin de backtest, pas la cible d’aujourd’hui.
          </span>
        </span>
      </button>
      {open && (
        <>
          <p className={styles.returnsNote}>
            Chaque ligne est une société que le dernier calcul a pu noter, ou qui est encore détenue dans la simulation.
            Un momentum <strong>N/A</strong> veut dire que ce titre n’a pas reçu de score ce jour-là : fenêtre incomplète, filtre (moyenne mobile, S&amp;P) ou exclusion. Ce n’est pas un prix manquant.
            Les rendements 1 sem.–1 an viennent des prix déjà en cache, seulement pour les titres passés dans le portefeuille. Les autres ne sont pas redemandés à Yahoo.
            Le nom de société vient des fondamentaux déjà chargés pour les positions actuelles.
          </p>
          {!rows && loading ? (
            <Skeleton height={240} />
          ) : rows?.length ? (
            <div className={`${styles.tableWrap} ${styles.returnsScroll}`}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <SortableTh k="ticker" text {...th}>Ticker</SortableTh>
                    <SortableTh k="name" text {...th}>Société</SortableTh>
                    <SortableTh k="weight" {...th}>Poids détenu</SortableTh>
                    <SortableTh k="momentum" {...th} title="Score du dernier calcul. N/A = pas de score ce jour-là (fenêtre, filtre ou exclusion).">Momentum</SortableTh>
                    <SortableTh k="beta" {...th}>Bêta</SortableTh>
                    <SortableTh k="volatility" {...th}>Volatilité</SortableTh>
                    {PERIOD_COLS.map(([k, l]) => <SortableTh key={l} k={k} {...th}>{l}</SortableTh>)}
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r) => (
                    <tr key={r.ticker} className={r.portfolio ? styles.rowHighlight : r.weight <= 0.0001 ? styles.rowMuted : ''}>
                      <td className={styles.tickerCell}>{r.portfolio ? <>★ {name}</> : r.ticker}</td>
                      <td className={styles.plain} title={r.name || undefined}>{r.portfolio ? '' : (r.name || '—')}</td>
                      <td>{r.portfolio ? '' : `${(r.weight * 100).toFixed(1)}%`}</td>
                      <td title={finite(r.momentum) ? undefined : 'Pas de score au dernier calcul'}>{finite(r.momentum) ? signed(r.momentum) : na}</td>
                      <td>{finite(r.beta) ? r.beta.toFixed(2) : na}</td>
                      <td>{finite(r.volatility) ? `${r.volatility.toFixed(2)}%` : na}</td>
                      {PERIOD_COLS.map(([k]) => <td key={k}>{signed(r[k as keyof ReturnsRow] as number | null)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className={styles.emptyLine}>{stale ? 'Analyse enregistrée avant l’ajout de ce tableau : clique « Actualiser » pour le calculer.' : 'Rendements indisponibles.'}</div>
          )}
        </>
      )}
    </section>
  );
}

function Methodology() {
  return (
    <details className={styles.method}>
      <summary>Sources et méthodologie</summary>
      <ul>
        <li><strong>Source</strong> : toutes les métriques financières viennent de Yahoo Finance (cache de 24 h par titre).</li>
        <li><strong>Moyennes du portefeuille</strong> : pondérées par le poids de chaque position ; une donnée manquante n’entre pas dans la moyenne.</li>
        <li><strong>P/E</strong> : &lt; 15 sous-évalué, 15–25 juste valeur, 25–35 cher, &gt; 35 surévalué.</li>
        <li><strong>PEG</strong> (P/E ÷ croissance des bénéfices) : &lt; 1 sous-évalué, 1–2 juste, &gt; 2 potentiellement surévalué.</li>
        <li><strong>Cours / valeur comptable</strong> : &lt; 1 potentiellement sous-évalué, 1–3 juste, &gt; 3 potentiellement surévalué.</li>
        <li><strong>Rendement du dividende</strong> : un rendement faible n’est pas forcément mauvais (titres de croissance).</li>
        <li><strong>Bêta</strong> : &lt; 0,8 faible, 0,8–1,2 équilibré, 1,2–1,5 modéré, &gt; 1,5 élevé.</li>
        <li>
          <strong>Titres canadiens</strong> : pour les fondamentaux seulement, ces tickers US ou OTC sont lus sur leur bourse canadienne,
          où Yahoo a de meilleures données. Les prix du backtest restent ceux du ticker saisi (en USD) ; pour simuler en CAD, saisis
          directement le ticker TSX (ex. POW.TO).
          <div className={styles.canadaList}>
            {CANADIAN_STATS_TICKERS.map(([from, to, name]) => (
              <span key={from} title={name}><code>{from}</code> → <code>{to}</code></span>
            ))}
          </div>
        </li>
      </ul>
    </details>
  );
}

/** `get_ticker_aliases_for_stats` of the engine (fundamentals only, prices keep the typed ticker). */
const CANADIAN_STATS_TICKERS: [string, string, string][] = [
  ['DLMAF', 'DOL.TO', 'Dollarama'], ['LBLCF', 'L.TO', 'Loblaw'], ['ANCTF', 'ATD.TO', 'Couche-Tard'], ['MRU', 'MRU.TO', 'Metro'],
  ['CNSWF', 'CSU.TO', 'Constellation Software'], ['TOITF', 'TOI.V', 'Topicus'], ['LMGIF', 'LMN.V', 'Lumine'],
  ['CLS', 'CLS.TO', 'Celestica'], ['CGI', 'GIB-A.TO', 'CGI'], ['DSGX', 'DSG.TO', 'Descartes'], ['MDALF', 'MDA.TO', 'MDA'],
  ['KRKNF', 'PNG.V', 'Kraken Robotics'], ['BN', 'BN.TO', 'Brookfield Corp'], ['BAM', 'BAM.TO', 'Brookfield Asset Mgmt'],
  ['FRFHF', 'FFH.TO', 'Fairfax'], ['PWCDF', 'POW.TO', 'Power Corp'], ['ENB', 'ENB.TO', 'Enbridge'], ['TRP', 'TRP.TO', 'TC Energy'],
  ['CNQ', 'CNQ.TO', 'Canadian Natural'], ['SU', 'SU.TO', 'Suncor'], ['CP', 'CP.TO', 'Canadien Pacifique'],
  ['CNI', 'CNR.TO', 'Canadien National'], ['BITF', 'BITF.TO', 'Bitfarms'], ['RY', 'RY.TO', 'Banque Royale'],
  ['TD', 'TD.TO', 'Banque TD'], ['BNS', 'BNS.TO', 'Banque Scotia'], ['BMO', 'BMO.TO', 'BMO'], ['CM', 'CM.TO', 'CIBC'],
];

// ---- empty state -----------------------------------------------------------------------

const focusOf = (label: string) => label.replace(/^Allocations · /, '');

function EmptyState({ running }: { running: boolean }) {
  const showAllocResult = useBacktestStore((s) => s.showAllocResult);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setLoading(true);
    loadLatestOnce('allocations')
      .then((hit) => {
        if (hit && !useBacktestStore.getState().alloc) showAllocResult(hit.result, hit.row.id, hit.row.label, focusOf(hit.row.label));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [showAllocResult]);

  async function loadLatest() {
    setLoading(true);
    setError('');
    try {
      const latest = await latestRun('backtest');
      if (!latest) throw new Error('Aucun backtest enregistré pour l’instant.');
      const { row, result } = await loadRun(latest.id);
      if (!result) throw new Error('Le résultat de ce run n’est plus disponible.');
      showAllocResult(result, row.id, row.label);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.emptyCard}>
      <div className={styles.emptyIcon}>◔</div>
      <h2>Analyse d’allocation</h2>
      {running ? (
        <p className={styles.emptyHint}>Calcul en cours… la page se remplit dès qu’il est terminé.</p>
      ) : (
        <>
          <p>
            Choisis un portfolio dans la barre ci-dessus, puis <strong>▶ Lancer l’allocation</strong> : un calcul court
            (juste l’historique nécessaire aux poids d’aujourd’hui) donne l’allocation cible, puis la page ajoute les fondamentaux,
            la composition par secteur, le risque et la comparaison aux benchmarks.
          </p>
          <p className={styles.emptyHint}>
            Pas besoin de lancer le backtest complet avant : le portfolio est pris tel qu’il est dans Construire, même modifié à l’instant.
          </p>
        </>
      )}
      <div className={styles.emptyActions}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={loadLatest} disabled={loading || running}>
          {loading ? 'Chargement…' : 'Ou utiliser le dernier backtest enregistré'}
        </button>
      </div>
      {error && <div className={styles.errorLine}>{error}</div>}
    </div>
  );
}

// ---- page ------------------------------------------------------------------------------

export default function AllocationsView() {
  const alloc = useBacktestStore((s) => s.alloc);
  const result = alloc?.result ?? null;
  const runId = alloc?.runId ?? null;
  const label = alloc?.label ?? '';
  const resultSource = alloc?.source ?? 'run';
  const saveError = alloc?.saveError ?? null;
  const running = useBacktestStore((s) => s.runs.some((r) => r.purpose === 'allocations' && isActive(r)));
  const clearAlloc = useBacktestStore((s) => s.clearAlloc);
  const client = useEngineStore((s) => s.client);

  const pfs = useMemo(() => (result ? okSummaries(result.summary) : []), [result]);
  const [selected, setSelected] = useState<number | null>(null);
  const focused = pfs.find((x) => x.name === alloc?.focus) ?? null;
  const p: PortfolioSummaryOk | null = pfs.find((x) => x.index === selected) ?? focused ?? pfs[0] ?? null;
  useEffect(() => setSelected(null), [result]);

  // Stats of a short window say nothing about the strategy: they belong to Résultats.
  const allocRun = label.startsWith('Allocations ·');
  const shortWindow = allocRun && Boolean(result?.summary.options?.start_date);
  const sim = result?.summary.simulation;

  const { analysis, loading, error, saved, source, refresh } = useAllocationAnalysis(client, result, runId, label, p);
  const { detail } = usePortfolioDetail(result, p?.index ?? null);
  const [myValue, setMyValue] = useMyValue(p?.name ?? '');
  const baseReport = analysis?.fundamentals ?? null;
  const report = useMemo(() => (myValue ? rescaleReport(baseReport, myValue) : baseReport), [baseReport, myValue]);
  const todayTable = p?.today?.table ?? null;
  const table = useMemo(() => (myValue ? rescaleTable(todayTable, myValue) : todayTable), [todayTable, myValue]);
  const companyNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const row of report?.rows ?? []) {
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      if (name && !name.startsWith('Erreur')) map[row.ticker] = name;
    }
    return map;
  }, [report]);
  const [soldNames, setSoldNames] = useState<Record<string, string>>({});
  const askedNames = useRef(new Set<string>());
  const names = useMemo(() => ({ ...soldNames, ...companyNames }), [soldNames, companyNames]);
  const lastRebalance = p?.timer?.last_rebalance || p?.last_rebalance_date || '';
  // What I hold until today's target is traded is the book of the rebalance BEFORE the last one (Nov 1 when the last is Dec 1).
  const programmed = previousRebalance(p?.timer?.frequency ?? '', lastRebalance) || lastRebalance;
  const [refDate, setRefDate] = useState('');
  const [returnsOpen, setReturnsOpen] = useState(false);
  const [showExits, setShowExits] = useState(true);
  useEffect(() => { setRefDate(programmed); }, [p?.index, programmed]);
  useEffect(() => {
    try {
      const stored = localStorage.getItem('alloc-show-exits');
      if (stored === '0' || stored === '1') setShowExits(stored === '1');
    } catch { /* private mode */ }
  }, []);
  const toggleExits = (v: boolean) => {
    setShowExits(v);
    try { localStorage.setItem('alloc-show-exits', v ? '1' : '0'); } catch { /* private mode */ }
  };
  const book = useMemo(
    () => referenceBook(detail?.allocations, refDate || programmed || null),
    [detail?.allocations, refDate, programmed],
  );
  const held = useMemo(() => (detail?.allocations ? new Set(book.held.keys()) : null), [detail?.allocations, book]);
  const bookScale = (() => {
    const bt = p?.today?.portfolio_value ?? null;
    return myValue && bt ? myValue / bt : bt ? 1 : 0;
  })();
  const refTable = useMemo(
    () => bookTable(detail?.holdings, book.date, bookScale, book.held),
    [detail?.holdings, book, bookScale],
  );
  const refPie = useMemo<PieSlices>(
    () => (refTable ? refTable.rows.filter((r) => r.alloc_pct > 0).map((r): [string, number] => [r.ticker, r.alloc_pct]).sort((a, b) => b[1] - a[1]) : []),
    [refTable],
  );
  // Mine on the reference date = the backtest's shares then, scaled by (my value / the backtest's value today).
  const heldShares = useMemo(() => {
    const bt = p?.today?.portfolio_value ?? null;
    const scale = myValue && bt ? myValue / bt : bt ? 1 : 0;
    return heldSharesAt(detail?.holdings, book.date, scale);
  }, [detail?.holdings, book.date, myValue, p?.today?.portfolio_value]);
  const exits = useMemo(() => {
    const current = new Set((table?.rows ?? []).filter((r) => r.ticker !== 'CASH').map((r) => r.ticker));
    return exitsFromBook(book.held, current);
  }, [book, table]);
  useEffect(() => {
    const quoteName = (latest: Record<string, unknown> | null | undefined) => {
      const n = latest?.longName ?? latest?.shortName;
      return typeof n === 'string' ? n.trim() : '';
    };
    if (!client) return;
    const need = exits
      .map((e) => e.ticker)
      .filter((t) => t && !companyNames[t] && !soldNames[t] && !askedNames.current.has(t));
    if (!need.length) return;
    for (const t of need) askedNames.current.add(t);
    let cancel = false;
    (async () => {
      const found: Record<string, string> = {};
      const missing: string[] = [];
      await Promise.all(need.map(async (t) => {
        const q = await client.storeQuote(t, false).catch(() => null);
        const name = q ? quoteName(q.latest) : '';
        if (name) found[t] = name;
        else missing.push(t);
      }));
      let cursor = 0;
      const refreshOne = async () => {
        while (cursor < missing.length) {
          const t = missing[cursor++];
          const q = await client.storeQuote(t, true).catch(() => null);
          const name = q ? quoteName(q.latest) : '';
          if (name) found[t] = name;
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, missing.length) }, refreshOne));
      if (!cancel && Object.keys(found).length) setSoldNames((prev) => ({ ...prev, ...found }));
    })();
    return () => {
      cancel = true;
      for (const t of need) askedNames.current.delete(t);
    };
  }, [exits, companyNames, soldNames, client]);
  const returnsRows = useMemo(
    () => (analysis?.returns === undefined ? null : supplementReturns(analysis.returns, detail?.metrics)),
    [analysis, detail?.metrics],
  );
  const capFor = useMemo(() => {
    const stocks = p?.config.stocks ?? [];
    const individual = new Map<string, number>();
    for (const s of stocks) {
      const cap = s.max_allocation_percent;
      if (cap != null && cap > 0) individual.set(s.ticker, cap / 100);
    }
    const global = p?.config.use_max_allocation ? (p.config.max_allocation_percent ?? 20) / 100 : null;
    return (ticker: string) => {
      const own = individual.get(ticker) ?? null;
      if (global == null) return own;
      if (own == null) return global;
      return Math.min(global, own);
    };
  }, [p]);
  if (!result || !p) {
    return (
      <div className={styles.page}>
        <EmptyState running={running} />
      </div>
    );
  }

  const today = p.today ?? null;
  const fullHistoryReason = allocRun && !shortWindow ? allocationWindow([p.config]).reason : null;
  const targetedTickers = p.config.use_targeted_rebalancing
    ? Object.entries(p.config.targeted_rebalancing_settings ?? {}).filter(([, s]) => s?.enabled).map(([t]) => t)
    : [];
  const pie: PieSlices = today?.pie?.length
    ? today.pie
    : Object.entries(p.today_weights ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v * 100]);
  const positions = pie.filter(([t]) => t !== 'CASH').length;
  // One color per ticker for both pies, so a name looks the same today and at the last rebalance.
  const pieColors = new Map<string, string>();
  for (const [t] of [...pie, ...refPie]) {
    if (t !== 'CASH' && !pieColors.has(t)) pieColors.set(t, SERIES_PALETTE[pieColors.size % SERIES_PALETTE.length]);
  }
  const w = report?.weighted ?? {};
  const updated = analysis ? new Date(analysis.created_at) : null;
  const allocDates = detail?.allocations?.dates ?? [];
  const bookControl = {
    value: refDate || programmed,
    snapped: book.date,
    min: allocDates[0],
    max: allocDates[allocDates.length - 1],
    programmed,
    onChange: setRefDate,
  };

  const exportAi = () => {
    if (!analysis) return;
    const safe = p.name.replace(/[^\w-]+/g, '_').slice(0, 60);
    const doc = myValue
      ? { ...analysis, portfolio: { ...analysis.portfolio, portfolio_value: myValue }, fundamentals: report }
      : analysis;
    downloadJson(`allocations-${safe}-${analysis.created_at.slice(0, 10)}.json`, aiContext(doc));
  };

  const print = () => {
    document.body.classList.add('print-allocations');
    const done = () => {
      document.body.classList.remove('print-allocations');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
  };

  return (
    <div className={`${styles.page} alloc-print-root`}>
      <header className={styles.hero}>
        <div className={styles.heroMain}>
          <span className={styles.eyebrow}>Analyse d’allocation · {today ? 'rebalancement du jour' : 'poids actuels'}</span>
          <div className={styles.heroTitleRow}>
            <select className={styles.heroSelect} value={p.index} onChange={(e) => setSelected(Number(e.target.value))} aria-label="Portfolio">
              {pfs.map((x) => <option key={x.index} value={x.index}>{x.name}</option>)}
            </select>
            {p.fusion && <span className={styles.tag}>Fusion</span>}
            {p.config.use_momentum && <span className={styles.tag}>Momentum</span>}
          </div>
          <div className={styles.heroMeta}>
            {shortWindow ? (
              <span title="Juste l’historique nécessaire aux fenêtres de momentum, de volatilité, de bêta et de moyenne mobile, plus un an pour les rendements récents : cible, poids détenus et rendements sont identiques à ceux d’un backtest complet.">
                Calcul court : {sim?.start} → {sim?.end}
              </span>
            ) : (
              <>
                {allocRun ? (
                  <span title={fullHistoryReason ? `Historique complet nécessaire : ${fullHistoryReason}` : undefined}>
                    Historique complet : {sim?.start} → {sim?.end}
                  </span>
                ) : (
                  <span>Run : {label || 'Backtest'}</span>
                )}
                {p.stats_display.CAGR && <span>CAGR {p.stats_display.CAGR}</span>}
                {p.stats_display.MaxDrawdown && <span>Drawdown max {p.stats_display.MaxDrawdown}</span>}
                {p.stats_display.Sharpe && <span>Sharpe {p.stats_display.Sharpe}</span>}
              </>
            )}
            {updated && (
              <span className={styles.status}>
                <i className={loading ? styles.dotBusy : saved === 'ok' ? styles.dotOk : saved === 'error' ? styles.dotErr : styles.dotIdle} />
                {loading
                  ? 'Mise à jour…'
                  : `Analyse du ${updated.toLocaleString('fr-CA', { dateStyle: 'short', timeStyle: 'short' })}${source === 'saved' ? ' (Supabase)' : ''}`}
                {saved === 'ok' && !loading && ' · enregistrée'}
                {saved === 'saving' && ' · enregistrement…'}
                {saved === 'error' && ' · non enregistrée'}
                {!runId && !loading && (isGuest() ? ' · mode invité' : resultSource === 'run' && !saveError ? ' · enregistrement du run…' : ' · non enregistrée')}
              </span>
            )}
          </div>
        </div>
        <div className={styles.heroActions}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={refresh}
            disabled={loading || !client}
            title={client ? 'Recharge seulement les fondamentaux et les benchmarks (sans recalculer l’allocation)' : 'Moteur hors ligne'}
          >
            ↻ Fondamentaux
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportAi} disabled={!analysis} title="Paramètres + résultats dans un seul JSON (prêt pour une IA)">
            Export JSON
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={print}>PDF</button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={clearAlloc}
            disabled={running}
            title="Vide la page pour repartir de zéro (le run reste dans l’Historique)"
          >
            ✕ Vider la page
          </button>
        </div>
      </header>

      {error && <div className={styles.errorLine}>{error}</div>}
      {analysis?.errors.fundamentals && analysis.benchmarks && <div className={styles.warnLine}>Fondamentaux : {analysis.errors.fundamentals}</div>}
      {analysis?.errors.benchmarks && analysis.fundamentals && <div className={styles.warnLine}>Benchmarks : {analysis.errors.benchmarks}</div>}

      <div className={styles.kpis}>
        <Kpi
          label={myValue ? 'Mon portefeuille' : shortWindow ? `Valeur simulée depuis ${sim?.start ?? '…'}` : 'Valeur simulée (backtest)'}
          value={money(myValue ?? today?.portfolio_value ?? null, 0)}
          hint={
            !myValue && shortWindow
              ? 'Sert juste d’échelle : entrez votre valeur réelle ci-dessous'
              : `${positions} position${positions > 1 ? 's' : ''}${pie.some(([t]) => t === 'CASH') ? ' + cash' : ''}`
          }
        />
        <Kpi label="P/E pondéré" value={finite(w.pe) ? w.pe.toFixed(2) : loading ? '…' : 'N/A'} hint={finite(w.pe) ? peRating(w.pe)[0] : 'Valorisation'} tone={finite(w.pe) ? peRating(w.pe)[1] : 'neutral'} />
        <Kpi label="Bêta pondéré" value={finite(w.beta) ? w.beta.toFixed(2) : loading ? '…' : 'N/A'} hint={finite(w.beta) ? betaRating(w.beta)[0] : 'Risque'} tone={finite(w.beta) ? betaRating(w.beta)[1] : 'neutral'} />
        <Kpi label="Rendement du dividende" value={finite(w.dividend_yield) ? pct(w.dividend_yield) : loading ? '…' : 'N/A'} hint={finite(w.dividend_yield) ? yieldRating(w.dividend_yield)[0] : 'Pondéré'} />
        <Kpi label="Secteur principal" value={report?.sectors[0]?.[0] ?? (loading ? '…' : 'N/A')} hint={report?.sectors[0] ? `${report.sectors[0][1].toFixed(1)}% de l’allocation` : 'Composition'} />
        <TimerKpi timer={p.timer ?? null} />
      </div>

      <nav className={styles.sectionNav} aria-label="Sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => {
              if (s.id === 'alloc-returns') setReturnsOpen(true);
              document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            {s.label}
          </button>
        ))}
      </nav>

      <Section
        id="alloc-today"
        title="Allocation cible aujourd’hui"
        sub={`Poids issus des dernières métriques${p.config.use_momentum ? ' de momentum' : ' de la configuration'} · actions arrondies au dixième au dernier prix connu`}
      >
        {targetedTickers.length > 0 && (
          <div className={styles.warnLine}>
            <strong>Rebalancement ciblé</strong> ({targetedTickers.join(', ')}) : contrairement au momentum, cette cible dépend de la date de
            départ du backtest. Elle reflète l’écart actuel du portefeuille simulé par rapport aux poids initiaux : ce n’est pas une
            stratégie qu’on peut recopier telle quelle depuis n’importe quel point de départ.
          </div>
        )}
        <ValueControl value={myValue} backtestValue={today?.portfolio_value ?? null} onChange={setMyValue} />
        <div className={styles.todayGrid}>
          <div className={styles.pieBox}><Pie slices={pie} height={320} colors={pieColors} /></div>
          <div>
            <AllocTable
              table={table}
              names={names}
              exits={exits}
              exitsPending={!detail?.allocations}
              held={held}
              heldShares={heldShares}
              book={bookControl}
              showExits={showExits}
              onShowExits={toggleExits}
              rebalance
            />
          </div>
        </div>
        {detail && !heldShares && (
          <p className={styles.refBookNote}>
            Colonne Action et composition du rebalancement précédent indisponibles : ce résultat ne contient pas les actions détenues à cette date
            {detail.analytics_errors?.holdings ? ` (${detail.analytics_errors.holdings})` : ''}. Relance le backtest pour les obtenir.
          </p>
        )}
        {refTable && refTable.rows.length > 0 && (
          <details className={styles.refBook}>
            <summary>Mon dernier rebalancement · composition au {book.date}</summary>
            <p className={styles.refBookNote}>Ce que tu détiens depuis ce rebalancement, avec ta valeur de portefeuille appliquée à la composition du backtest à cette date : c’est la base de « Nouveau / Conservé / À vendre » et de la colonne Action au-dessus.</p>
            <div className={styles.todayGrid}>
              <div className={styles.pieBox}><Pie slices={refPie} height={320} colors={pieColors} /></div>
              <div><AllocTable table={refTable} names={names} /></div>
            </div>
          </details>
        )}
      </Section>

      <ReturnsSection
        rows={returnsRows}
        loading={loading}
        stale={Boolean(analysis) && analysis?.returns === undefined}
        name={p.name}
        names={names}
        open={returnsOpen}
        onOpen={setReturnsOpen}
      />

      {today && Object.keys(today.weights).length > 0 && (
        <PurchaseCalculator
          weights={today.weights}
          prices={today.prices}
          names={names}
          exits={exits}
          held={held}
          book={bookControl}
          portfolioValue={myValue}
          capFor={capFor}
          showExits={showExits}
          onShowExits={toggleExits}
        />
      )}

      <FundamentalsSection report={report} loading={loading} name={p.name} />
      <RiskSection report={report} loading={loading} />
      <CompositionSection report={report} loading={loading} />
      <BenchmarksSection rows={analysis?.benchmarks ?? null} loading={loading} name={p.name} />

      <div id="alloc-history" className={styles.anchor}>
        {detail?.allocations && detail.allocations.dates.length > 0 ? (
          <AllocationHistorySection allocations={detail.allocations} />
        ) : (
          <Section id="alloc-history-empty" title="Allocations historiques">
            <div className={styles.emptyLine}>{detail ? 'Aucun historique d’allocation pour ce portfolio.' : 'Chargement de l’historique…'}</div>
          </Section>
        )}
      </div>

      <Methodology />
    </div>
  );
}
