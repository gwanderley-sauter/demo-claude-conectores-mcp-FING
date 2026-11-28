import { describe, expect, it } from 'vitest';
import { computeLayout, LayoutError, type Box, type Slot } from '@mosaico/shared';

const area: Box = { x: 100, y: 200, width: 1600, height: 800 };

const inside = (s: Slot, a: Box) =>
  s.x >= a.x - 0.01 &&
  s.y >= a.y - 0.01 &&
  s.x + s.size <= a.x + a.width + 0.01 &&
  s.y + s.size <= a.y + a.height + 0.01;

const overlaps = (a: Slot, b: Slot) =>
  a.x < b.x + b.size - 0.01 &&
  b.x < a.x + a.size - 0.01 &&
  a.y < b.y + b.size - 0.01 &&
  b.y < a.y + a.size - 0.01;

const noOverlap = (slots: Slot[]) =>
  slots.every((a, i) => slots.slice(i + 1).every((b) => !overlaps(a, b)));

describe('computeLayout', () => {
  it.each([1, 7, 30, 120])('grid com %i desenhos cabe na área, sem sobreposição', (count) => {
    const layout = computeLayout({ shape: 'grid', area, count });
    expect(layout.slots).toHaveLength(count);
    expect(layout.slots.every((s) => inside(s, area))).toBe(true);
    expect(noOverlap(layout.slots)).toBe(true);
  });

  it('grid escolhe a célula maior possível (2 desenhos numa área larga ficam lado a lado)', () => {
    const layout = computeLayout({ shape: 'grid', area, count: 2 });
    expect(layout.cell).toBe(800);
    expect(layout.slots[0]!.y).toBe(layout.slots[1]!.y);
  });

  it.each([1, 12, 80])('circle com %i desenhos cabe na área, sem sobreposição', (count) => {
    const layout = computeLayout({ shape: 'circle', area, count });
    expect(layout.slots).toHaveLength(count);
    expect(layout.slots.every((s) => inside(s, area))).toBe(true);
    expect(noOverlap(layout.slots)).toBe(true);
  });

  it.each([20, 60, 150])('word "FING" com %i desenhos', (count) => {
    const layout = computeLayout({ shape: 'word', area, count, word: 'FING' });
    expect(layout.slots).toHaveLength(count);
    expect(layout.slots.every((s) => inside(s, area))).toBe(true);
    expect(noOverlap(layout.slots)).toBe(true);
    // A palavra é bem mais larga que alta.
    expect(layout.bbox.width).toBeGreaterThan(layout.bbox.height * 1.5);
  });

  it('erros claros para entradas impossíveis', () => {
    expect(() => computeLayout({ shape: 'grid', area, count: 0 })).toThrow(LayoutError);
    expect(() => computeLayout({ shape: 'word', area, count: 5 })).toThrow(LayoutError);
    expect(() => computeLayout({ shape: 'word', area, count: 5, word: 'x'.repeat(13) })).toThrow(
      LayoutError,
    );
  });
});
