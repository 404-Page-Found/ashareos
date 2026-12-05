import { useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { sma } from '../../shared/indicators';
import { t } from '../../shared/i18n';
import type { Bar } from '../../shared/types';
import { changeClass, fmtCompact, fmtFixed } from '../format';

const WIDTH = 800;
const HEIGHT = 380;
const PAD_LEFT = 6;
const PAD_RIGHT = 58;
const PRICE_TOP = 10;
const PRICE_BOTTOM = 268;
const VOLUME_TOP = 288;
const VOLUME_BOTTOM = 358;
const VISIBLE_BARS = 120;
const GRID_LINES = 4;
const MA_PERIODS = [5, 10, 20] as const;

/** Bar slots reserved to the right of the last bar for the target range. */
const TARGET_SLOTS = 12;

interface Props {
  name: string;
  /** Predicted close range; drawn as a wedge after the last bar. */
  target?: { low: number; mid: number; high: number };
  bars: readonly Bar[];
  /** Date of a provisional bar whose volume is a full-session estimate. */
  projectedDate?: string;
  /** Decimals for prices. */
  digits?: number;
}

/** Candlestick chart with MA5/10/20 and volume, drawn as plain SVG. Red = up, green = down (A-share convention). */
export function KlineChart({ name, bars, digits = 2, target, projectedDate }: Props) {
  const [hover, setHover] = useState<number | null>(null);

  const view = useMemo(() => {
    const start = Math.max(0, bars.length - VISIBLE_BARS);
    const visible = bars.slice(start);
    const close = bars.map((b) => b.close);
    const mas = MA_PERIODS.map((period) => ({ period, values: sma(close, period).slice(start) }));
    let lo = Infinity;
    let hi = -Infinity;
    let maxVolume = 0;
    for (const bar of visible) {
      lo = Math.min(lo, bar.low);
      hi = Math.max(hi, bar.high);
      maxVolume = Math.max(maxVolume, bar.volume);
    }
    for (const { values } of mas) {
      for (const v of values) {
        if (Number.isFinite(v)) {
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
      }
    }
    if (target) {
      lo = Math.min(lo, target.low);
      hi = Math.max(hi, target.high);
    }
    const pad = (hi - lo) * 0.04 || hi * 0.01 || 1;
    return { visible, mas, lo: lo - pad, hi: hi + pad, maxVolume };
  }, [bars, target]);

  const { visible, mas, lo, hi, maxVolume } = view;
  if (visible.length === 0) return <p className="empty">{t('chart.empty')}</p>;

  const plotWidth = WIDTH - PAD_LEFT - PAD_RIGHT;
  const slots = visible.length + (target ? TARGET_SLOTS : 0);
  const step = plotWidth / slots;
  const x = (i: number) => PAD_LEFT + step * (i + 0.5);
  const y = (price: number) => PRICE_BOTTOM - ((price - lo) / (hi - lo)) * (PRICE_BOTTOM - PRICE_TOP);
  const volumeY = (volume: number) => VOLUME_BOTTOM - (maxVolume > 0 ? volume / maxVolume : 0) * (VOLUME_BOTTOM - VOLUME_TOP);
  const bodyWidth = Math.max(1, step * 0.68);

  const onMove = (event: MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const index = Math.floor((px - PAD_LEFT) / step);
    setHover(index >= 0 && index < visible.length ? index : null);
  };

  const hoverIndex = hover !== null && hover < visible.length ? hover : null;
  const shownIndex = hoverIndex ?? visible.length - 1;
  const shown = visible[shownIndex]!;
  const previous = bars[bars.length - visible.length + shownIndex - 1];
  const tone = changeClass(previous ? shown.close - previous.close : shown.close - shown.open);

  return (
    <figure className="chart">
      <figcaption className="chart-legend">
        <span className="chart-date">{shown.date}</span>
        <span>
          {t('chart.open')} <b className={tone}>{fmtFixed(shown.open, digits)}</b>
        </span>
        <span>
          {t('chart.high')} <b className={tone}>{fmtFixed(shown.high, digits)}</b>
        </span>
        <span>
          {t('chart.low')} <b className={tone}>{fmtFixed(shown.low, digits)}</b>
        </span>
        <span>
          {t('chart.close')} <b className={tone}>{fmtFixed(shown.close, digits)}</b>
        </span>
        <span>
          {t(shown.date === projectedDate ? 'chart.volumeProjected' : 'chart.volume')} <b>{fmtCompact(shown.volume)}</b>
        </span>
        {mas.map(({ period, values }) => (
          <span key={period} className={`ma ma${period}`}>
            MA{period} {fmtFixed(values[shownIndex], digits)}
          </span>
        ))}
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={t('chart.ariaLabel', { name, count: visible.length })}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {Array.from({ length: GRID_LINES + 1 }, (_, i) => {
          const price = lo + ((hi - lo) * i) / GRID_LINES;
          return (
            <g key={i}>
              <line className="grid" x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={y(price)} y2={y(price)} />
              <text className="axis" x={WIDTH - PAD_RIGHT + 6} y={y(price) + 4}>
                {fmtFixed(price, digits)}
              </text>
            </g>
          );
        })}
        <line className="grid" x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={VOLUME_BOTTOM} y2={VOLUME_BOTTOM} />

        {visible.map((bar, i) => {
          const rising = bar.close >= bar.open;
          const top = y(Math.max(bar.open, bar.close));
          const bottom = y(Math.min(bar.open, bar.close));
          return (
            <g key={bar.date} className={rising ? 'candle up' : 'candle down'}>
              <line x1={x(i)} x2={x(i)} y1={y(bar.high)} y2={y(bar.low)} />
              <rect x={x(i) - bodyWidth / 2} y={top} width={bodyWidth} height={Math.max(1, bottom - top)} />
              <rect
                className="volume"
                x={x(i) - bodyWidth / 2}
                y={volumeY(bar.volume)}
                width={bodyWidth}
                height={Math.max(0, VOLUME_BOTTOM - volumeY(bar.volume))}
              />
            </g>
          );
        })}

        {mas.map(({ period, values }) => {
          const points = values.flatMap((v, i) => (Number.isFinite(v) ? [`${x(i).toFixed(1)},${y(v).toFixed(1)}`] : []));
          return <polyline key={period} className={`ma-line ma${period}`} points={points.join(' ')} />;
        })}

        {target && (
          <g className="target-range" data-testid="target-range">
            <polygon
              points={`${x(visible.length - 1)},${y(visible.at(-1)!.close)} ${x(slots - 1)},${y(target.high)} ${x(slots - 1)},${y(target.low)}`}
            />
            <line x1={x(visible.length - 1)} x2={x(slots - 1)} y1={y(visible.at(-1)!.close)} y2={y(target.mid)} />
          </g>
        )}

        {hoverIndex !== null && <line className="crosshair" x1={x(hoverIndex)} x2={x(hoverIndex)} y1={PRICE_TOP} y2={VOLUME_BOTTOM} />}

        <text className="axis" x={PAD_LEFT} y={HEIGHT - 6}>
          {visible[0]!.date}
        </text>
        <text className="axis" x={WIDTH - PAD_RIGHT} y={HEIGHT - 6} textAnchor="end">
          {visible.at(-1)!.date}
        </text>
      </svg>
    </figure>
  );
}
