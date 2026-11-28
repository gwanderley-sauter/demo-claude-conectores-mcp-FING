import { ILLUSTRATIONS_PREFIX, illustrationKey, isDrawingId } from './drawing-id.js';
import type { DrawingStore } from './store/types.js';

/**
 * Resultado do redesenho feito pelo Claude, guardado em ilustracoes/<id>.json.
 * - done: há ilustracoes/<id>.svg e .png (fundo transparente).
 * - flagged: o Claude achou o desenho impróprio e não ilustrou (vai para a moderação).
 * - failed: erro de API ou SVG inválido; o mosaico usa o desenho original.
 */
export interface IllustrationInfo {
  status: 'done' | 'flagged' | 'failed';
  /** O que o desenho mostra, em poucas palavras (pt-BR). */
  subject?: string;
  reason?: string;
  model?: string;
  createdAt: string;
}

export async function readIllustrationInfo(
  store: DrawingStore,
  id: string,
): Promise<IllustrationInfo | null> {
  const raw = await store.readFile(illustrationKey(id, 'json'));
  return raw ? (JSON.parse(raw.toString('utf8')) as IllustrationInfo) : null;
}

/** Status de todas as ilustrações já processadas, por drawing_id. */
export async function readIllustrationIndex(
  store: DrawingStore,
): Promise<Map<string, IllustrationInfo>> {
  const ids = (await store.listKeys(ILLUSTRATIONS_PREFIX))
    .filter((key) => key.endsWith('.json'))
    .map((key) => key.slice(ILLUSTRATIONS_PREFIX.length, -'.json'.length))
    .filter(isDrawingId);
  const infos = await Promise.all(ids.map((id) => readIllustrationInfo(store, id)));
  return new Map(
    ids.flatMap((id, i) => (infos[i] ? [[id, infos[i]] as [string, IllustrationInfo]] : [])),
  );
}
