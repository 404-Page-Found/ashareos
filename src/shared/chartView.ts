/**
 * Visible-window state for the K-line chart: which slice of the bar series is
 * on screen. Pure functions so zoom/pan behaviour is unit-testable; the React
 * component only holds a { start, count } pair.
 */

export interface ChartView {
  /** Index of the first visible bar. */
  start: number;
  /** Number of visible bars. */
  count: number;
}

/** Default window: the most recent bars. */
export const DEFAULT_VISIBLE_BARS = 120;
/** Zoom-in stops here so candles stay readable. */
export const MIN_VISIBLE_BARS = 20;

/** Multiplicative zoom step per wheel notch or button press. */
const ZOOM_FACTOR = 1.25;

export function defaultView(total: number): ChartView {
  const count = Math.min(DEFAULT_VISIBLE_BARS, Math.max(total, 0));
  return { start: Math.max(0, total - count), count };
}

export function clampView(view: ChartView, total: number): ChartView {
  if (total <= 0) return { start: 0, count: 0 };
  const min = Math.min(MIN_VISIBLE_BARS, total);
  const count = Math.min(Math.max(Math.round(view.count), min), total);
  const start = Math.min(Math.max(Math.round(view.start), 0), total - count);
  return { start, count };
}

/**
 * Zoom by one step, keeping the bar at `anchorFraction` (0 = left edge,
 * 1 = right edge of the plot) at the same on-screen position.
 */
export function zoomView(view: ChartView, total: number, direction: 'in' | 'out', anchorFraction = 0.5): ChartView {
  const current = clampView(view, total);
  if (current.count === 0) return current;
  const anchor = Math.min(1, Math.max(0, anchorFraction));
  const scaled = Math.round(current.count * (direction === 'in' ? 1 / ZOOM_FACTOR : ZOOM_FACTOR));
  // Rounding must still move at least one bar, or small windows feel stuck.
  const count = direction === 'in' ? Math.min(scaled, current.count - 1) : Math.max(scaled, current.count + 1);
  const anchorIndex = current.start + anchor * current.count;
  return clampView({ start: Math.round(anchorIndex - anchor * count), count }, total);
}

/** Move the window by whole bars: positive shows newer bars, negative older. */
export function panView(view: ChartView, total: number, deltaBars: number): ChartView {
  const current = clampView(view, total);
  return clampView({ start: current.start + Math.trunc(deltaBars), count: current.count }, total);
}

export function isDefaultView(view: ChartView, total: number): boolean {
  const current = clampView(view, total);
  const base = defaultView(total);
  return current.start === base.start && current.count === base.count;
}
