import { describe, expect, it } from 'vitest';
import {
  ANONYMOUS_HANDLE,
  cleanOriginalHandle,
  createDrawingId,
  drawingKey,
  isDrawingId,
  normalizeHandle,
  parseDrawingId,
} from '@mosaico/shared';

describe('normalizeHandle', () => {
  it.each([
    ['@Maria.Silva', 'maria.silva'],
    ['  @@joão_ção ', 'joao_cao'],
    ['Maria Silva 🎨', 'mariasilva'],
    ['linkedin-slug-123', 'linkedinslug123'],
    ['..__abc__..', 'abc'],
    ['x'.repeat(50), 'x'.repeat(30)],
  ])('%s → %s', (input, expected) => {
    expect(normalizeHandle(input)).toBe(expected);
  });

  it.each([undefined, null, '', '@', '   ', '🎨🎨', '._.'])('%s vira anonimo', (input) => {
    expect(normalizeHandle(input)).toBe(ANONYMOUS_HANDLE);
  });

  it('não termina em ponto depois de truncar', () => {
    expect(normalizeHandle(`${'a'.repeat(29)}.b`)).toBe('a'.repeat(29));
  });
});

describe('cleanOriginalHandle', () => {
  it('remove caracteres de controle e limita o tamanho', () => {
    expect(cleanOriginalHandle(' @maria\n​ ')).toBe('@maria');
    expect(cleanOriginalHandle('a'.repeat(300))).toHaveLength(100);
  });
});

describe('drawing id', () => {
  it('gera e interpreta o id', () => {
    const now = new Date('2026-11-27T15:30:12.345Z');
    const id = createDrawingId('maria.silva', now);
    expect(id).toMatch(/^maria\.silva_20261127T153012345Z-[0-9a-f]{4}$/);
    expect(isDrawingId(id)).toBe(true);
    expect(parseDrawingId(id)).toEqual({ handle: 'maria.silva', createdAt: now });
    expect(drawingKey(id, 'svg')).toBe(`desenhos/${id}.svg`);
  });

  it('aceita handle terminado em underline', () => {
    const id = createDrawingId('ana_');
    expect(parseDrawingId(id)?.handle).toBe('ana_');
  });

  it.each([
    '../etc/passwd',
    'maria',
    'MARIA_20261127T153012345Z-abcd',
    'a_20261127T153012345Z-zzzz',
  ])('rejeita %s', (id) => {
    expect(isDrawingId(id)).toBe(false);
    expect(parseDrawingId(id)).toBeNull();
  });
});
