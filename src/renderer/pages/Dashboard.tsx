import { t, tDynamic } from '../../shared/i18n';
import { MIN_BARS } from '../../shared/rules/engine';
import type { Direction } from '../../shared/rules/engine';
import { isMarketRelativePrediction } from '../../shared/rules/marketRelative';
import { HORIZON_OPTIONS } from '../../shared/settings';
import { isAShare, priceDigits } from '../../shared/symbols';
import type { AppContext } from '../App';
import { BarsGate, DataStatus, Disclaimer, SecurityPicker, hasBars } from '../components/common';
import { KlineChart } from '../components/KlineChart';
import { fmtFixed, fmtParams, fmtPct, fmtPrice, fmtSigned, fmtTime } from '../format';

const TONE: Record<Direction, string> = { up: 'up', down: 'down', neutral: 'flat' };
const ARROW: Record<Direction, string> = { up: '▲', down: '▼', neutral: '■' };

export function DashboardPage({ ctx }: { ctx: AppContext }) {
  const { settings, selected, bars, analysis } = ctx;
  const pre = settings.preClose;
  const preSupported = !selected || isAShare(selected.symbol);
  const preActive = pre.enabled && preSupported;
  const digits = selected ? priceDigits(selected.symbol) : 2;
  const prediction = analysis?.prediction ?? null;
  const merge = analysis?.preClose.merge ?? null;
  const quote = selected ? ctx.quoteOf(selected.symbol) : undefined;

  return (
    <div className="page">
      <h1>{t('dashboard.title')}</h1>
      <Disclaimer />

      <section className="panel controls" aria-label={t('dashboard.title')}>
        <SecurityPicker watchlist={ctx.watchlist} selected={selected} onSelect={ctx.select} />

        <fieldset className="field" disabled={preActive}>
          <legend>{t('dashboard.horizon')}</legend>
          <div className="segmented" data-testid="horizon-selector">
            {HORIZON_OPTIONS.map((n) => (
              <button
                key={n}
                className={!preActive && settings.horizon === n ? 'active' : undefined}
                aria-pressed={!preActive && settings.horizon === n}
                onClick={() => void ctx.updateSettings({ horizon: n })}
              >
                {t('dashboard.horizonOption', { n })}
              </button>
            ))}
          </div>
          {preActive && <p className="muted small">{t('dashboard.horizonLockedByPreClose')}</p>}
        </fieldset>

        <label className="toggle">
          <input
            type="checkbox"
            checked={pre.enabled}
            data-testid="preclose-toggle"
            onChange={(event) => void ctx.updateSettings({ preClose: { enabled: event.target.checked } })}
          />
          <span>{t('dashboard.preCloseToggle')}</span>
        </label>
      </section>

      {pre.enabled && !preSupported && (
        <p className="notice warn" role="status">
          {t('dashboard.preCloseUnsupported')}
        </p>
      )}

      {preActive && analysis && (
        <section className="panel" aria-label={t('dashboard.preCloseToggle')}>
          <p className={analysis.preClose.inTradingHours && merge?.provisional ? 'notice ok' : 'notice warn'} role="status">
            {t(
              !analysis.preClose.inTradingHours
                ? 'dashboard.realtimeOutOfTradingHours'
                : merge?.provisional
                  ? 'dashboard.realtimeInTradingHours'
                  : 'dashboard.realtimeInTradingHoursNoQuote',
            )}
          </p>
          {merge?.provisional && quote && (
            <p className="muted">
              {t('dashboard.provisional', { price: fmtPrice(quote.price, digits), time: fmtTime(quote.time), scale: fmtFixed(merge.volumeScale) })}
            </p>
          )}
          {merge && !merge.provisional && analysis && (
            <p className="muted">{t('dashboard.preCloseNoQuote', { date: analysis.bars.at(-1)?.date ?? '--' })}</p>
          )}
        </section>
      )}

      {settings.predictor === 'marketRelative' && analysis && analysis.predictor === 'rules' && (
        <p className="notice warn" role="status">
          {t('dashboard.challengerFallback')}
        </p>
      )}

      {!hasBars(bars) || !analysis ? (
        <section className="panel">
          <BarsGate selected={selected} bars={bars} />
        </section>
      ) : !prediction ? (
        <section className="panel">
          <p className="notice warn" role="status">
            {t('dashboard.notEnoughBars', { min: MIN_BARS, count: analysis.bars.length })}
          </p>
          <DataStatus result={bars.result} error={bars.error} />
        </section>
      ) : (
        <div className="dash-grid">
          <section className="panel dash-chart" aria-label={t('chart.title', { name: selected?.name ?? '' })}>
            <h2>{selected ? t('chart.title', { name: selected.name }) : t('chart.empty')}</h2>
            {selected && (
              <KlineChart
                name={selected.name}
                bars={analysis.bars}
                digits={digits}
                target={prediction.target}
                projectedDate={merge?.provisional && merge.volumeScale > 1 ? analysis.bars.at(-1)?.date : undefined}
              />
            )}
          </section>
          <section className="cards dash-cards" aria-label={t('dashboard.direction')} data-testid="prediction">
            <div className="card">
              <span className="card-label">{t('dashboard.direction')}</span>
              <span className={`card-value ${TONE[prediction.direction]}`} data-testid="direction">
                <span aria-hidden="true">{ARROW[prediction.direction]} </span>
                {t(`direction.${prediction.direction}`)}
              </span>
              <span className="card-hint">
                {preActive ? t('dashboard.nextSession') : t('dashboard.horizonLabel', { n: prediction.horizon })}
              </span>
            </div>
            <div className="card">
              <span className="card-label">{t('dashboard.score')}</span>
              <span className={`card-value ${TONE[prediction.direction]}`}>{fmtSigned(prediction.score, 1)}</span>
              <span className="card-hint">
                {t('dashboard.scoreHint', { threshold: prediction.directionThreshold, regime: t(`regime.${prediction.regime}`) })}
              </span>
            </div>
            {isMarketRelativePrediction(prediction) && (
              <div className="card wide">
                <span className="card-label">
                  {t('dashboard.challengerTitle')} · {t('dashboard.challengerBadge')}
                </span>
                <span className="card-value">
                  {fmtPct(prediction.expected.totalPct)}
                  <span className="card-sub">
                    {' '}
                    {t('dashboard.challengerDecomposition', {
                      market: fmtPct(prediction.expected.marketPct),
                      excess: fmtPct(prediction.expected.excessPct),
                    })}
                  </span>
                </span>
                <span className="card-hint">
                  {t('dashboard.challengerHint', {
                    benchmark: prediction.benchmark.symbol,
                    n: prediction.horizon,
                    train: prediction.trainSamples,
                  })}
                </span>
              </div>
            )}
            <div className="card">
              <span className="card-label">{t('dashboard.confidence')}</span>
              <span className="card-value">
                {t(`confidence.${prediction.confidence.level}`)}
                <span className="card-sub"> {prediction.confidence.value}/100</span>
              </span>
              <meter min={0} max={100} value={prediction.confidence.value} aria-label={t('dashboard.confidence')} />
            </div>
            <div className="card wide">
              <span className="card-label">{t(prediction.target.kind === 'close' ? 'dashboard.targetClose' : 'dashboard.targetRange')}</span>
              <span className="card-value">
                {fmtPrice(prediction.target.low, digits)} – {fmtPrice(prediction.target.high, digits)}
              </span>
              <span className="card-hint">
                {t('dashboard.targetMid', { price: fmtPrice(prediction.target.mid, digits) })}（
                {fmtPct((prediction.target.mid / prediction.basePrice - 1) * 100)}） · {t('dashboard.basePrice')} {fmtPrice(prediction.basePrice, digits)} ·{' '}
                {t('dashboard.asOf', { date: prediction.asOf })}
              </span>
            </div>
          </section>

          <section className="panel dash-rules" aria-labelledby="rules-fired">
            <div className="panel-head">
              <h2 id="rules-fired">{t('dashboard.rulesFired')}</h2>
              <button onClick={() => ctx.navigate('indicators')}>{t('dashboard.viewDetails')}</button>
            </div>
            <ul className="rule-list">
              {prediction.rules.map((rule) => (
                <li key={rule.id}>
                  <span className={`rule-score ${rule.score > 0 ? 'up' : rule.score < 0 ? 'down' : 'flat'}`}>{fmtSigned(rule.score, 1)}</span>
                  <span>
                    <b>{t(`rule.name.${rule.id}`)}</b>
                    {'：'}
                    {tDynamic(`rule.reason.${rule.reason}`, fmtParams(rule.params, digits), 'rule.reason.insufficient')}
                  </span>
                </li>
              ))}
            </ul>
            <DataStatus result={bars.result} error={bars.error} />
          </section>
        </div>
      )}
    </div>
  );
}
