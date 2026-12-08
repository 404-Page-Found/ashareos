import { useMemo, useState } from 'react';
import { runBacktest } from '../../shared/backtest';
import type { BacktestReport } from '../../shared/backtest';
import { A_SHARE_COSTS, NO_COSTS, feesModelled } from '../../shared/backtest';
import { t } from '../../shared/i18n';
import { completedBars, liveCutoffDate } from '../../shared/preclose';
import { MIN_BARS } from '../../shared/rules/engine';
import type { Direction } from '../../shared/rules/engine';
import { HORIZON_OPTIONS } from '../../shared/settings';
import { priceLimit } from '../../shared/symbols';
import type { AppContext } from '../App';
import { BarsGate, DataStatus, Disclaimer, SecurityPicker, hasBars } from '../components/common';
import { fmtFixed, fmtPct, fmtSigned } from '../format';

const DIRECTIONS: Direction[] = ['up', 'down', 'neutral'];
const pct = (ratio: number | null): string => (ratio === null ? '--' : `${fmtFixed(ratio * 100, 1)}%`);

function EquityChart({ equity }: { equity: BacktestReport['equity'] }) {
  const width = 800;
  const height = 220;
  const pad = { left: 8, right: 50, top: 10, bottom: 22 };
  const values = equity.map((point) => point.value);
  const lo = Math.min(1, ...values);
  const hi = Math.max(1, ...values);
  const span = hi - lo || 1;
  const x = (i: number) => pad.left + ((width - pad.left - pad.right) * i) / Math.max(1, equity.length - 1);
  const y = (v: number) => height - pad.bottom - ((v - lo) / span) * (height - pad.top - pad.bottom);
  const first = equity[0]!;
  const last = equity.at(-1)!;
  return (
    <svg className="equity" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('backtest.equityAria', { from: first.date, to: last.date })}>
      <line className="grid" x1={pad.left} x2={width - pad.right} y1={y(1)} y2={y(1)} />
      <text className="axis" x={width - pad.right + 6} y={y(1) + 4}>
        1.00
      </text>
      <text className="axis" x={width - pad.right + 6} y={y(last.value) + 4}>
        {fmtFixed(last.value)}
      </text>
      <polyline className="equity-line" points={equity.map((point, i) => `${x(i).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ')} />
      <text className="axis" x={pad.left} y={height - 6}>
        {first.date}
      </text>
      <text className="axis" x={width - pad.right} y={height - 6} textAnchor="end">
        {last.date}
      </text>
    </svg>
  );
}

export function BacktestPage({ ctx }: { ctx: AppContext }) {
  const { selected, bars, settings } = ctx;
  const [horizon, setHorizon] = useState(settings.horizon);

  // Only completed sessions are scored. The cutoff is a date string, so the backtest is not
  // recomputed on every tick of the clock.
  const cutoff = selected ? liveCutoffDate(selected.symbol, ctx.now) : '';
  const history = useMemo(() => completedBars(bars.result?.bars ?? [], cutoff), [bars.result, cutoff]);
  const report = useMemo(
    () =>
      selected && history.length > 0
        ? runBacktest(
            history,
            { horizon, targetKind: 'close', priceLimit: priceLimit(selected.symbol, selected.name) },
            feesModelled(selected.symbol) ? A_SHARE_COSTS : NO_COSTS,
          )
        : null,
    [history, horizon, selected],
  );

  return (
    <div className="page">
      <h1>{t('backtest.title')}</h1>
      <Disclaimer />

      <section className="panel controls">
        <SecurityPicker watchlist={ctx.watchlist} selected={selected} onSelect={ctx.select} />
        <fieldset className="field">
          <legend>{t('dashboard.horizon')}</legend>
          <div className="segmented">
            {HORIZON_OPTIONS.map((n) => (
              <button key={n} className={horizon === n ? 'active' : undefined} aria-pressed={horizon === n} onClick={() => setHorizon(n)}>
                {t('dashboard.horizonOption', { n })}
              </button>
            ))}
          </div>
        </fieldset>
      </section>

      {!hasBars(bars) || !report ? (
        <section className="panel">
          <BarsGate selected={selected} bars={bars} />
        </section>
      ) : report.samples === 0 ? (
        <section className="panel">
          <p className="notice warn" role="status">
            {t('backtest.noSamples', { min: MIN_BARS + horizon, count: history.length })}
          </p>
          {selected && !feesModelled(selected.symbol) && <p className="notice warn">{t('backtest.feesNotModelled')}</p>}
        </section>
      ) : (
        <>
          <p className="muted">{t('backtest.period', { from: report.from ?? '--', to: report.to ?? '--' })}</p>
          <section className="cards" aria-label={t('backtest.title')} data-testid="backtest-metrics">
            <div className="card">
              <span className="card-label">{t('backtest.hitRate')}</span>
              <span className="card-value">{pct(report.hitRate)}</span>
              <span className="card-hint">{t('backtest.hitRateHint', { hits: report.hits, signals: report.signals })}</span>
            </div>
            <div className="card">
              <span className="card-label">{t('backtest.avgError')}</span>
              <span className="card-value">{report.avgErrorPct === null ? '--' : `${fmtFixed(report.avgErrorPct)}%`}</span>
              <span className="card-hint">{t('backtest.avgErrorHint')}</span>
            </div>
            <div className="card">
              <span className="card-label">{t('backtest.maxDrawdown')}</span>
              <span className="card-value">{fmtFixed(report.maxDrawdownPct)}%</span>
              <span className="card-hint">{t('backtest.maxDrawdownHint')}</span>
            </div>
            <div className="card">
              <span className="card-label">{t('backtest.coverage')}</span>
              <span className="card-value">{pct(report.rangeCoverage)}</span>
              <span className="card-hint">{t('backtest.coverageHint')}</span>
            </div>
            <div className="card">
              <span className="card-label">{t('backtest.strategyReturn')}</span>
              <span className="card-value">{fmtPct(report.strategyReturnPct)}</span>
              <span className="card-hint">{t('backtest.strategyReturnHint', { n: report.horizon })}</span>
            </div>
            <div className="card">
              <span className="card-label">{t('backtest.buyHold')}</span>
              <span className="card-value">{fmtPct(report.buyHoldReturnPct)}</span>
              <span className="card-hint">{t('backtest.buyHoldHint')}</span>
            </div>
            <div className="card">
              <span className="card-label">{t('backtest.excessReturn')}</span>
              <span className="card-value">
                {report.excessReturnPts === null ? '--' : `${fmtSigned(report.excessReturnPts)} ${t('backtest.pointsUnit')}`}
              </span>
              <span className="card-hint">{t('backtest.excessReturnHint')}</span>
            </div>
            <div className="card">
              <span className="card-label">{t('backtest.samples')}</span>
              <span className="card-value">{report.samples}</span>
              <span className="card-hint">{t('backtest.samplesHint')}</span>
            </div>
          </section>

          <section className="panel" aria-labelledby="by-direction">
            <h2 id="by-direction">{t('backtest.byDirection')}</h2>
            <table className="plain">
              <thead>
                <tr>
                  <th scope="col">{t('backtest.colDirection')}</th>
                  <th scope="col" className="num">
                    {t('backtest.colCount')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colHits')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colRate')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {DIRECTIONS.map((direction) => {
                  const bucket = report.byDirection[direction];
                  const scored = direction !== 'neutral';
                  return (
                    <tr key={direction}>
                      <th scope="row">{t(`direction.${direction}`)}</th>
                      <td className="num">{bucket.count}</td>
                      <td className="num">{scored ? bucket.hits : '--'}</td>
                      <td className="num">{scored && bucket.count > 0 ? pct(bucket.hits / bucket.count) : '--'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          <section className="panel" aria-labelledby="by-rule">
            <h2 id="by-rule">{t('backtest.byRule')}</h2>
            <table className="plain">
              <thead>
                <tr>
                  <th scope="col">{t('backtest.colRule')}</th>
                  <th scope="col" className="num">
                    {t('backtest.colActive')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colIc')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colRate')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.ruleMetrics.perRule.map((rule) => (
                  <tr key={rule.id}>
                    <th scope="row">{t(`rule.name.${rule.id}`)}</th>
                    <td className="num">{rule.active}</td>
                    <td className="num">{rule.ic === null ? '--' : fmtFixed(rule.ic, 3)}</td>
                    <td className="num">{pct(rule.hitRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">{t('backtest.byRuleHint', { n: report.horizon })}</p>
          </section>

          <section className="panel" aria-labelledby="score-buckets">
            <h2 id="score-buckets">{t('backtest.scoreBuckets')}</h2>
            <table className="plain">
              <thead>
                <tr>
                  <th scope="col">{t('backtest.colRange')}</th>
                  <th scope="col" className="num">
                    {t('backtest.colCount')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colAvgReturn')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colUpRate')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.ruleMetrics.scoreBuckets.map((bucket) => (
                  <tr key={bucket.min}>
                    <th scope="row">{`${bucket.min} ~ ${bucket.max}`}</th>
                    <td className="num">{bucket.count}</td>
                    <td className="num">{bucket.avgReturnPct === null ? '--' : fmtPct(bucket.avgReturnPct)}</td>
                    <td className="num">{pct(bucket.upRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">{t('backtest.scoreBucketsHint', { n: report.horizon })}</p>
          </section>

          <section className="panel" aria-labelledby="confidence-calibration">
            <h2 id="confidence-calibration">{t('backtest.confidenceCalibration')}</h2>
            <table className="plain">
              <thead>
                <tr>
                  <th scope="col">{t('backtest.colBucket')}</th>
                  <th scope="col" className="num">
                    {t('backtest.colCount')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colAvgConfidence')}
                  </th>
                  <th scope="col" className="num">
                    {t('backtest.colAccuracy')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.ruleMetrics.confidenceBuckets.map((bucket) => (
                  <tr key={bucket.min}>
                    <th scope="row">{`${bucket.min} ~ ${bucket.max}`}</th>
                    <td className="num">{bucket.count}</td>
                    <td className="num">{bucket.avgConfidence === null ? '--' : fmtFixed(bucket.avgConfidence, 0)}</td>
                    <td className="num">{pct(bucket.accuracy)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">{t('backtest.confidenceCalibrationHint')}</p>
          </section>

          {report.equity.length > 1 && (
            <section className="panel" aria-labelledby="equity-title">
              <h2 id="equity-title">{t('backtest.equity')}</h2>
              <EquityChart equity={report.equity} />
            </section>
          )}

          <section className="panel">
            {selected && !feesModelled(selected.symbol) && <p className="notice warn">{t('backtest.feesNotModelled')}</p>}
            <p className="muted small">{t('backtest.notes', { n: horizon })}</p>
            <DataStatus result={bars.result} error={bars.error} />
          </section>
        </>
      )}
    </div>
  );
}
