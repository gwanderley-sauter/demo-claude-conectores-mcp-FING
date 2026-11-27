import { createStoreFromEnv, FsDrawingStore, log } from '@mosaico/shared';
import { createMcpApp } from './app.js';

const port = Number(process.env.PORT ?? 8081);
const production = process.env.STORAGE === 'gcs';

const secret = process.env.MCP_PATH_SECRET ?? (production ? '' : 'dev');
if (production && secret.length < 16) {
  throw new Error('MCP_PATH_SECRET ausente ou curto demais (mínimo 16 caracteres).');
}

const publicUrl = process.env.PUBLIC_URL ?? `http://localhost:${port}`;
const store = createStoreFromEnv(process.env, { devFilesBaseUrl: `${publicUrl}/_dev/files` });

const app = createMcpApp({
  store,
  secret,
  signedUrlTtlSeconds: Number(process.env.SIGNED_URL_TTL_SECONDS ?? 3600),
  devFilesDir: store instanceof FsDrawingStore ? store.rootDir : undefined,
});

app.listen(port, () => {
  log('INFO', 'mcp no ar', { port, storage: production ? 'gcs' : 'fs' });
  // Só no dev: em produção o segredo nunca vai para o log.
  if (!production) log('INFO', `conector local: ${publicUrl}/mcp/${secret}`);
});
