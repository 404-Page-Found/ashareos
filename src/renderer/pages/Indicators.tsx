import { t, tDynamic } from '../../shared/i18n';
import { MIN_BARS } from '../../shared/rules/engine';
import { priceDigits } from '../../shared/symbols';
import type { AppContext } from '../App';
import { BarsGate, DataStatus, SecurityPicker, hasBars } from '../components/common';
import { fmtCompact, fmtFixed, fmtParams, fmtSigned } from '../format';

export function IndicatorsPage({ ctx }: { ctx: AppContext }) {
  const { selected, bars, analysis } = ctx;
  const indicators = analysis?.indicators ?? null;
  const prediction = analysis?.prediction ?? null;
  const digits = selected ? priceDigits(selected.symbol) : 2;
  const last = (analysis?.bars.length ?? 0) - 1;
  const lastBar = analysis?.bars[last];
  const at = (series: number[] | undefined) => series?.[last];
  const join = (values: (number | undefined)[], format: (v: number | undefined) => string = (v) => fmtFixed(v, digits)) => values.map((v) => format(v)).join(' / ');

  const atrValue = at(indicators?.atr14);
  const rows: [string, string][] = indicators
    ? [
        [t('indicators.name.ma'), join([at(indicators.ma5), at(indicators.ma10), at(indicators.ma20), at(indicators.ma60)])],
        [t('indicators.name.macd'), join([at(indicators.macd.dif), at(indicators.macd.dea), at(indicators.macd.hist)], (v) => fmtFixed(v, 3))],
        [t('indicators.name.rsi'), fmtFixed(at(indicators.rsi14))],
        [t('indicators.name.kdj'), join([at(indicators.kdj.k), at(indicators.kdj.d), at(indicators.kdj.j)])],
        [t('indicators.name.boll'), join([at(indicators.boll.upper), at(indicators.boll.mid), at(indicators.boll.lower)])],
        [
          t('indicators.name.atr'),
          `${fmtFixed(atrValue, digits)} / ${fmtFixed(atrValue !== undefined && lastBar ? (atrValue / lastBar.close) * 100 : undefined)}%`,
        ],
        [t('indicators.name.volRatio'), fmtFixed(at(indicators.volRatio))],
        [t('indicators.name.obv'), join([at(indicators.obv), at(indicators.obvMa20)], fmtCompact)],
      ]
    : [];

  return (
    <div className="page">
      <h1>{t('indicators.title')}</h1>
      <section className="panel controls">
        <SecurityPicker watchlist={ctx.watchlist} selected={selected} onSelect={ctx.select} />
        {lastBar && <span className="muted">{t('dashboard.asOf', { date: lastBar.date })}</span>}
      </section>

      {!hasBars(bars) || !analysis ? (
        <section className="panel">
          <BarsGate selected={selected} bars={bars} />
        </section>
      ) : (
        <>
          {indicators && (
            <section className="panel" aria-labelledby="indicator-values">
              <h2 id="indicator-values">{t('indicators.values')}</h2>
              <table className="plain">
                <thead>
                  <tr>
                    <th scope="col">{t('indicators.colIndicator')}</th>
                    <th scope="col" className="num">
                      {t('indicators.colValue')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([name, value]) => (
                    <tr key={name}>
                      <th scope="row">{name}</th>
                      <td className="num">{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className="panel" aria-labelledby="rule-explanations">
            <h2 id="rule-explanations">{t('indicators.rules')}</h2>
            {prediction ? (
              <>
                <table className="plain rules" data-testid="rules-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('indicators.colRule')}</th>
                      <th scope="col" className="num">
                        {t('indicators.colWeight')}
                      </th>
                      <th scope="col" className="num">
                        {t('indicators.colScore')}
                      </th>
                      <th scope="col">{t('indicators.colWhy')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {prediction.rules.map((rule) => {
                      const tone = rule.score > 0 ? 'up' : rule.score < 0 ? 'down' : 'flat';
                      const stance = rule.score > 0 ? 'indicators.bullish' : rule.score < 0 ? 'indicators.bearish' : 'indicators.neutral';
                      return (
                        <tr key={rule.id}>
                          <th scope="row">{t(`rule.name.${rule.id}`)}</th>
                          <td className="num">{rule.weight}</td>
                          <td className={`num ${tone}`}>
                            {fmtSigned(rule.score, 2)} <span className="small">{t(stance)}</span>
                          </td>
                          <td>{tDynamic(`rule.reason.${rule.reason}`, fmtParams(rule.params, digits), 'rule.reason.insufficient')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">{t('dashboard.score')}</th>
                      <td />
                      <td className="num">
                        <b>{fmtSigned(prediction.score, 1)}</b>
                      </td>
                      <td>
                        {t(`direction.${prediction.direction}`)} · {t('dashboard.confidence')} {t(`confidence.${prediction.confidence.level}`)}（
                        {prediction.confidence.value}/100）
                      </td>
                    </tr>
                  </tfoot>
                </table>
                <p className="muted small">{t('indicators.formula')}</p>
              </>
            ) : (
              <p className="notice warn" role="status">
                {indicators ? t('rule.reason.insufficient') : t('dashboard.notEnoughBars', { min: MIN_BARS, count: analysis.bars.length })}
              </p>
            )}
            <DataStatus result={bars.result} error={bars.error} />
          </section>
        </>
      )}
    </div>
  );
}
