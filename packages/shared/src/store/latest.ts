import { ANONYMOUS_HANDLE } from '../handle.js';
import type { DrawingRecord } from './types.js';

/** Quem enviou: o aparelho, quando conhecido; senão o @ (desenhos anônimos nunca se agrupam). */
export function authorKey(record: DrawingRecord): string {
  if (record.clientId) return `client:${record.clientId}`;
  if (record.handle !== ANONYMOUS_HANDLE) return `handle:${record.handle}`;
  return `id:${record.id}`;
}

/**
 * Mantém só o envio mais recente de cada pessoa, em ordem cronológica.
 * A exclusão é avaliada depois: se o último envio foi excluído, a pessoa fica de fora.
 */
export function latestPerAuthor(records: DrawingRecord[]): DrawingRecord[] {
  const latest = new Map<string, DrawingRecord>();
  for (const record of records) {
    const key = authorKey(record);
    const current = latest.get(key);
    if (!current || record.createdAt > current.createdAt) latest.set(key, record);
  }
  return [...latest.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
