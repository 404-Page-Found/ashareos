import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { sma } from '../../shared/indicators';
import { clampView, defaultView, isDefaultView, MIN_VISIBLE_BARS, panView, zoomView } from '../../shared/chartView';
import type { ChartView } from '../../shared/chartView';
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
const GRID_LINES = 4;
const MA_PERIODS = [5, 10, 20] as const;

/** Bar slots reserved to the right of the last bar for the target range. */
const TARGET_SLOTS = 12;

const PLOT_WIDTH = WIDTH - PAD_LEFT - PAD_RIGHT;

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

/**
 * Candlestick chart with MA5/10/20 and volume, drawn as plain SVG. Red = up, green = down (A-share convention).
 * Operations: wheel or +/- buttons zoom around the cursor, drag or arrow keys pan through history,
 * Home/End jump to the oldest/newest bars, and the reset button restores the latest view.
 */
export function KlineChart({ name, bars, digits = 2, target, projectedDate }: Props) {
  const [view, setView] = useState<ChartView>(() => defaultView(bars.length));
  const [hover, setHover] = useState<{ index: number; py: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ pointerId: number; lastX: number; pending: number } | null>(null);

  // A different stock or an extended series restarts from the latest view. Keyed on the
  // series itself: callers hand in a fresh array identity on every refresh, and resetting
  // on identity would wipe the view whenever data is re-analysed.
  const seriesKey = bars.length === 0 ? 'empty' : `${bars.length}:${bars[0]!.date}:${bars.at(-1)!.date}`;
  useEffect(() => {
    setView(defaultView(bars.length));
    setHover(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on series changes only, not array identity
  }, [seriesKey]);

  // React attaches wheel listeners passively, so zoom needs a native one to stop the page scrolling.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * WIDTH;
      const anchor = Math.min(1, Math.max(0, (px - PAD_LEFT) / PLOT_WIDTH));
      setView((current) => zoomView(current, bars.length, event.deltaY < 0 ? 'in' : 'out', anchor));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [bars.length]);

  const frame = useMemo(() => {
    const window_ = clampView(view, bars.length);
    const visible = bars.slice(window_.start, window_.start + window_.count);
    const close = bars.map((b) => b.close);
    const mas = MA_PERIODS.map((period) => ({
      period,
      values: sma(close, period).slice(window_.start, window_.start + window_.count),
    }));
    // The target wedge hangs off the last bar, so it only exists when that bar is visible.
    const showTarget = Boolean(target) && window_.start + window_.count >= bars.length;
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
    if (target && showTarget) {
      lo = Math.min(lo, target.low);
      hi = Math.max(hi, target.high);
    }
    const pad = (hi - lo) * 0.04 || hi * 0.01 || 1;
    return { ...window_, visible, mas, showTarget, lo: lo - pad, hi: hi + pad, maxVolume };
  }, [bars, view, target]);

  const { visible, mas, lo, hi, maxVolume, showTarget } = frame;
  if (visible.length === 0) return <p className="empty">{t('chart.empty')}</p>;

  const slots = visible.length + (showTarget ? TARGET_SLOTS : 0);
  const step = PLOT_WIDTH / slots;
  const x = (i: number) => PAD_LEFT + step * (i + 0.5);
  const y = (price: number) => PRICE_BOTTOM - ((price - lo) / (hi - lo)) * (PRICE_BOTTOM - PRICE_TOP);
  const priceAt = (py: number) => lo + ((PRICE_BOTTOM - py) / (PRICE_BOTTOM - PRICE_TOP)) * (hi - lo);
  const volumeY = (volume: number) => VOLUME_BOTTOM - (maxVolume > 0 ? volume / maxVolume : 0) * (VOLUME_BOTTOM - VOLUME_TOP);
  const bodyWidth = Math.max(1, step * 0.68);
  const pannable = frame.count < bars.length;

  const updateHover = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const py = ((event.clientY - rect.top) / rect.height) * HEIGHT;
    const index = Math.floor((px - PAD_LEFT) / step);
    setHover(index >= 0 && index < visible.length ? { index, py } : null);
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !pannable) return;
    dragRef.current = { pointerId: event.pointerId, lastX: event.clientX, pending: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    updateHover(event);
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const dx = ((event.clientX - drag.lastX) / rect.width) * WIDTH;
    drag.lastX = event.clientX;
    // Dragging right pulls older bars into view; sub-bar movement accumulates until it rounds to a bar.
    drag.pending -= dx / step;
    const whole = Math.trunc(drag.pending);
    if (whole !== 0) {
      drag.pending -= whole;
      setView((current) => panView(current, bars.length, whole));
    }
  };

  const endDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  };

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const stride = Math.max(1, Math.round(frame.count / 10)) * (event.shiftKey ? 5 : 1);
    if (event.key === 'ArrowLeft') setView((current) => panView(current, bars.length, -stride));
    else if (event.key === 'ArrowRight') setView((current) => panView(current, bars.length, stride));
    else if (event.key === 'Home') setView((current) => panView(current, bars.length, -bars.length));
    else if (event.key === 'End') setView(() => defaultView(bars.length));
    else if (event.key === '+' || event.key === '=') setView((current) => zoomView(current, bars.length, 'in'));
    else if (event.key === '-') setView((current) => zoomView(current, bars.length, 'out'));
    else return;
    event.preventDefault();
  };

  const hoverIndex = hover !== null && hover.index < visible.length ? hover.index : null;
  const shownIndex = hoverIndex ?? visible.length - 1;
  const shown = visible[shownIndex]!;
  const previous = bars[frame.start + shownIndex - 1];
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
      <div className="chart-body">
        <svg
          ref={svgRef}
          className={`chart-svg${pannable ? ' pannable' : ''}${dragging ? ' dragging' : ''}`}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label={t('chart.ariaLabel', { name, count: visible.length })}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => {
            if (!dragRef.current) setHover(null);
          }}
          onKeyDown={onKeyDown}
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

          {target && showTarget && (
            <g className="target-range" data-testid="target-range">
              <polygon
                points={`${x(visible.length - 1)},${y(visible.at(-1)!.close)} ${x(slots - 1)},${y(target.high)} ${x(slots - 1)},${y(target.low)}`}
              />
              <line x1={x(visible.length - 1)} x2={x(slots - 1)} y1={y(visible.at(-1)!.close)} y2={y(target.mid)} />
            </g>
          )}

          {hoverIndex !== null && (
            <line className="crosshair" x1={x(hoverIndex)} x2={x(hoverIndex)} y1={PRICE_TOP} y2={VOLUME_BOTTOM} />
          )}
          {hoverIndex !== null && hover && hover.py >= PRICE_TOP && hover.py <= PRICE_BOTTOM && (
            <g className="crosshair-h">
              <line className="crosshair" x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={hover.py} y2={hover.py} />
              <rect className="crosshair-tag" x={WIDTH - PAD_RIGHT + 1} y={hover.py - 7} width={PAD_RIGHT - 2} height={14} />
              <text className="axis" x={WIDTH - PAD_RIGHT + 6} y={hover.py + 4}>
                {fmtFixed(priceAt(hover.py), digits)}
              </text>
            </g>
          )}

          <text className="axis" x={PAD_LEFT} y={HEIGHT - 6}>
            {visible[0]!.date}
          </text>
          <text className="axis" x={WIDTH - PAD_RIGHT} y={HEIGHT - 6} textAnchor="end">
            {visible.at(-1)!.date}
          </text>
        </svg>
        <div className="chart-toolbar">
          <button
            type="button"
            aria-label={t('chart.zoomIn')}
            title={t('chart.zoomIn')}
            disabled={frame.count <= Math.min(MIN_VISIBLE_BARS, bars.length)}
            onClick={() => setView((current) => zoomView(current, bars.length, 'in'))}
          >
            +
          </button>
          <button
            type="button"
            aria-label={t('chart.zoomOut')}
            title={t('chart.zoomOut')}
            disabled={frame.count >= bars.length}
            onClick={() => setView((current) => zoomView(current, bars.length, 'out'))}
          >
            −
          </button>
          <button
            type="button"
            className="reset"
            disabled={isDefaultView(view, bars.length)}
            onClick={() => setView(defaultView(bars.length))}
          >
            {t('chart.resetView')}
          </button>
        </div>
      </div>
    </figure>
  );
}
