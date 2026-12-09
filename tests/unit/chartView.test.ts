import { describe, expect, it } from 'vitest';
import {
  clampView,
  DEFAULT_VISIBLE_BARS,
  defaultView,
  isDefaultView,
  MIN_VISIBLE_BARS,
  panView,
  zoomView,
} from '../../src/shared/chartView';

describe('defaultView', () => {
  it('shows the most recent DEFAULT_VISIBLE_BARS bars', () => {
    expect(defaultView(300)).toEqual({ start: 180, count: DEFAULT_VISIBLE_BARS });
  });

  it('shows everything when fewer bars than the default exist', () => {
    expect(defaultView(50)).toEqual({ start: 0, count: 50 });
    expect(defaultView(0)).toEqual({ start: 0, count: 0 });
  });
});

describe('clampView', () => {
  it('keeps the window inside the series', () => {
    expect(clampView({ start: -5, count: 40 }, 300)).toEqual({ start: 0, count: 40 });
    expect(clampView({ start: 290, count: 40 }, 300)).toEqual({ start: 260, count: 40 });
    expect(clampView({ start: 0, count: 500 }, 300)).toEqual({ start: 0, count: 300 });
  });

  it('never zooms below MIN_VISIBLE_BARS while bars remain', () => {
    expect(clampView({ start: 100, count: 3 }, 300)).toEqual({ start: 100, count: MIN_VISIBLE_BARS });
  });

  it('fills the whole series when the series is shorter than MIN_VISIBLE_BARS', () => {
    expect(clampView({ start: 2, count: 3 }, 10)).toEqual({ start: 0, count: 10 });
  });

  it('rounds fractional state and empties an empty series', () => {
    expect(clampView({ start: 10.4, count: 30.6 }, 300)).toEqual({ start: 10, count: 31 });
    expect(clampView({ start: 4, count: 9 }, 0)).toEqual({ start: 0, count: 0 });
  });
});

describe('zoomView', () => {
  it('zooms in and out by one step', () => {
    const zoomed = zoomView({ start: 180, count: 120 }, 300, 'in');
    expect(zoomed.count).toBeLessThan(120);
    const back = zoomView(zoomed, 300, 'out');
    expect(back.count).toBeGreaterThan(zoomed.count);
  });

  it('keeps the anchored bar at the same position', () => {
    const before = { start: 100, count: 100 };
    const after = zoomView(before, 400, 'in', 0.25);
    const anchorBefore = before.start + 0.25 * before.count;
    const anchorAfter = after.start + 0.25 * after.count;
    expect(Math.abs(anchorAfter - anchorBefore)).toBeLessThanOrEqual(1);
  });

  it('moves at least one bar even on small windows', () => {
    const view = { start: 90, count: 21 };
    expect(zoomView(view, 300, 'in').count).toBe(20);
  });

  it('stops at MIN_VISIBLE_BARS when zooming in and at the series length when zooming out', () => {
    let view = { start: 180, count: 120 };
    for (let i = 0; i < 20; i++) view = zoomView(view, 300, 'in');
    expect(view.count).toBe(MIN_VISIBLE_BARS);
    for (let i = 0; i < 20; i++) view = zoomView(view, 300, 'out');
    expect(view).toEqual({ start: 0, count: 300 });
  });

  it('keeps the newest bars reachable when zooming out near the end', () => {
    const view = zoomView({ start: 260, count: 40 }, 300, 'out', 0.9);
    expect(view.start + view.count).toBeLessThanOrEqual(300);
  });
});

describe('panView', () => {
  it('moves by whole bars and clamps at both ends', () => {
    expect(panView({ start: 180, count: 120 }, 300, -30)).toEqual({ start: 150, count: 120 });
    expect(panView({ start: 180, count: 120 }, 300, 50)).toEqual({ start: 180, count: 120 });
    expect(panView({ start: 180, count: 120 }, 300, -1000)).toEqual({ start: 0, count: 120 });
    expect(panView({ start: 0, count: 300 }, 300, 10)).toEqual({ start: 0, count: 300 });
  });
});

describe('isDefaultView', () => {
  it('recognises the default and anything else', () => {
    expect(isDefaultView(defaultView(300), 300)).toBe(true);
    expect(isDefaultView({ start: 170, count: 120 }, 300)).toBe(false);
    expect(isDefaultView(zoomView(defaultView(300), 300, 'in'), 300)).toBe(false);
  });
});
