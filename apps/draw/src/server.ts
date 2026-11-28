import { serve } from '@hono/node-server';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createAnthropicClient, createStoreFromEnv, log } from '@mosaico/shared';
import { createDrawApp } from './app.js';
import { claudeIllustrate, DEFAULT_ILLUSTRATION_MODEL, Illustrator } from './illustrator.js';

const port = Number(process.env.PORT ?? 8080);
// Em produção o build do Vite fica em dist/web; no dev quem serve o front é o Vite.
const builtWeb = fileURLToPath(new URL('./web/', import.meta.url));
const webRoot = process.env.WEB_ROOT ?? (existsSync(builtWeb) ? builtWeb : undefined);

const store = createStoreFromEnv();

// Redesenho pelo Claude: liga quando há chave da API (ILLUSTRATION=off desliga).
const illustrationOn = !!process.env.ANTHROPIC_API_KEY && process.env.ILLUSTRATION !== 'off';
const model = process.env.ILLUSTRATION_MODEL ?? DEFAULT_ILLUSTRATION_MODEL;
const illustrator = illustrationOn
  ? new Illustrator(
      store,
      claudeIllustrate(createAnthropicClient(), {
        model,
        effort: (process.env.ILLUSTRATION_EFFORT as 'medium' | undefined) ?? 'medium',
      }),
      { concurrency: Number(process.env.ILLUSTRATION_CONCURRENCY ?? 8), model },
    )
  : undefined;

if (illustrator) {
  // Recupera o que ficou sem ilustração (reinício, deploy) agora e a cada minuto.
  const sweep = () =>
    illustrator
      .sweep()
      .catch((err: unknown) => log('ERROR', 'sweep falhou', { error: String(err) }));
  void sweep();
  setInterval(() => void sweep(), 60_000).unref();
}

const app = createDrawApp({
  store,
  illustrator,
  webRoot,
  timerSeconds: Number(process.env.TIMER_SECONDS ?? 150),
});

serve({ fetch: app.fetch, port }, (info) => {
  log('INFO', 'draw no ar', {
    port: info.port,
    storage: process.env.STORAGE ?? 'fs',
    webRoot,
    illustration: illustrationOn ? model : 'off',
  });
});
