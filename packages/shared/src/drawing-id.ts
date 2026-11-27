import { randomBytes } from 'node:crypto';

export const DRAWINGS_PREFIX = 'desenhos/';
export const MOSAICS_PREFIX = 'mosaicos/';

const DRAWING_ID_RE = /^([a-z0-9._]{1,30})_(\d{8}T\d{9}Z)-([0-9a-f]{4})$/;

/** Carimbo compacto e ordenável: 20261127T153012345Z. */
export function compactTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, '');
}

function parseCompactTimestamp(ts: string): Date {
  const iso = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(9, 11)}:${ts.slice(11, 13)}:${ts.slice(13, 15)}.${ts.slice(15, 18)}Z`;
  return new Date(iso);
}

/** Id do desenho: `<handle>_<timestamp>-<rand>`. O handle já deve estar normalizado. */
export function createDrawingId(handle: string, now = new Date()): string {
  return `${handle}_${compactTimestamp(now)}-${randomBytes(2).toString('hex')}`;
}

export function isDrawingId(value: string): boolean {
  return DRAWING_ID_RE.test(value);
}

export function parseDrawingId(id: string): { handle: string; createdAt: Date } | null {
  const match = DRAWING_ID_RE.exec(id);
  if (!match) return null;
  return { handle: match[1]!, createdAt: parseCompactTimestamp(match[2]!) };
}

export function drawingKey(id: string, ext: 'svg' | 'png'): string {
  return `${DRAWINGS_PREFIX}${id}.${ext}`;
}

export function mosaicKey(now = new Date()): string {
  return `${MOSAICS_PREFIX}mosaico_${compactTimestamp(now)}.png`;
}
