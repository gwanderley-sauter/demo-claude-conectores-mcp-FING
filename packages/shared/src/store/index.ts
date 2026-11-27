import { fileURLToPath } from 'node:url';
import { FsDrawingStore } from './fs.js';
import { GcsDrawingStore } from './gcs.js';
import type { DrawingStore } from './types.js';

export * from './types.js';
export * from './latest.js';
export { FsDrawingStore } from './fs.js';
export { GcsDrawingStore } from './gcs.js';

/** .data/ na raiz do repo: os dois serviços enxergam a mesma pasta no dev local. */
export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../../../.data', import.meta.url));

/**
 * STORAGE=gcs exige BUCKET. Qualquer outro valor usa o disco local (DATA_DIR),
 * o que permite rodar tudo sem credenciais de nuvem.
 */
export function createStoreFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: { devFilesBaseUrl?: string } = {},
): DrawingStore {
  if (env.STORAGE === 'gcs') {
    if (!env.BUCKET) throw new Error('STORAGE=gcs requer a variável BUCKET.');
    return new GcsDrawingStore(env.BUCKET);
  }
  return new FsDrawingStore(env.DATA_DIR ?? DEFAULT_DATA_DIR, options.devFilesBaseUrl);
}
