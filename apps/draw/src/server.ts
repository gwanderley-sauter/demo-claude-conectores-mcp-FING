import { serve } from '@hono/node-server';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createStoreFromEnv, log } from '@mosaico/shared';
import { createDrawApp } from './app.js';

const port = Number(process.env.PORT ?? 8080);
// Em produção o build do Vite fica em dist/web; no dev quem serve o front é o Vite.
const builtWeb = fileURLToPath(new URL('./web/', import.meta.url));
const webRoot = process.env.WEB_ROOT ?? (existsSync(builtWeb) ? builtWeb : undefined);

const app = createDrawApp({
  store: createStoreFromEnv(),
  webRoot,
  timerSeconds: Number(process.env.TIMER_SECONDS ?? 150),
});

serve({ fetch: app.fetch, port }, (info) => {
  log('INFO', 'draw no ar', { port: info.port, storage: process.env.STORAGE ?? 'fs', webRoot });
});
