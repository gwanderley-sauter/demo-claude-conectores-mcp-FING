import {
  createAnthropicClient,
  createStoreFromEnv,
  DEFAULT_CLAUDE_MODEL,
  FsDrawingStore,
  log,
} from '@mosaico/shared';
import { createMcpApp } from './app.js';
import { claudeScene, SceneDirector } from './scene.js';

const port = Number(process.env.PORT ?? 8081);
const production = process.env.STORAGE === 'gcs';

const secret = process.env.MCP_PATH_SECRET ?? (production ? '' : 'dev');
if (production && secret.length < 16) {
  throw new Error('MCP_PATH_SECRET ausente ou curto demais (mínimo 16 caracteres).');
}

const publicUrl = process.env.PUBLIC_URL ?? `http://localhost:${port}`;
const store = createStoreFromEnv(process.env, { devFilesBaseUrl: `${publicUrl}/_dev/files` });

// Cena única pelo Claude: liga quando há chave da API (SCENE=off desliga).
const sceneOn = !!process.env.ANTHROPIC_API_KEY && process.env.SCENE !== 'off';
const sceneModel = process.env.SCENE_MODEL ?? DEFAULT_CLAUDE_MODEL;
const scene = sceneOn
  ? new SceneDirector(
      store,
      claudeScene(createAnthropicClient(), {
        model: sceneModel,
        effort: (process.env.SCENE_EFFORT as 'high' | undefined) ?? 'high',
      }),
    )
  : undefined;

const app = createMcpApp({
  store,
  scene,
  secret,
  signedUrlTtlSeconds: Number(process.env.SIGNED_URL_TTL_SECONDS ?? 3600),
  devFilesDir: store instanceof FsDrawingStore ? store.rootDir : undefined,
});

app.listen(port, () => {
  log('INFO', 'mcp no ar', {
    port,
    storage: production ? 'gcs' : 'fs',
    scene: sceneOn ? sceneModel : 'off',
  });
  // Só no dev: em produção o segredo nunca vai para o log.
  if (!production) log('INFO', `conector local: ${publicUrl}/mcp/${secret}`);
});
