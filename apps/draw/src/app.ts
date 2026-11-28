import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  cleanOriginalHandle,
  createDrawingId,
  InvalidSvgError,
  latestPerAuthor,
  log,
  normalizeHandle,
  renderPng,
  sanitizeSvg,
  type DrawingStore,
} from '@mosaico/shared';
import { RateLimiter } from './rate-limit.js';

export interface DrawAppOptions {
  /** Redesenho pelo Claude em segundo plano; ausente quando não há chave da API. */
  illustrator?: { enqueue(id: string): void };
  store: DrawingStore;
  /** Pasta com o build do Vite (index.html, telao.html, assets/). */
  webRoot?: string;
  timerSeconds: number;
  maxSvgBytes?: number;
  pngWidth?: number;
  statsCacheMs?: number;
  /** Envios por aparelho: rajada e reposição por segundo. */
  clientLimit?: { capacity: number; refillPerSecond: number };
  /**
   * Envios por IP. Generoso de propósito: no Wi-Fi do evento a plateia inteira
   * pode sair pelo mesmo IP (NAT).
   */
  ipLimit?: { capacity: number; refillPerSecond: number };
  now?: () => Date;
}

interface Stats {
  drawings: number;
  participants: number;
  updatedAt: string;
}

const CLIENT_ID_RE = /^[a-zA-Z0-9-]{8,64}$/;

export function createDrawApp(options: DrawAppOptions) {
  const {
    store,
    illustrator,
    webRoot,
    timerSeconds,
    maxSvgBytes = 2 * 1024 * 1024,
    pngWidth = 1024,
    statsCacheMs = 2000,
    now = () => new Date(),
  } = options;
  const clientLimiter = new RateLimiter(
    options.clientLimit?.capacity ?? 3,
    options.clientLimit?.refillPerSecond ?? 1 / 20,
  );
  const ipLimiter = new RateLimiter(
    options.ipLimit?.capacity ?? 300,
    options.ipLimit?.refillPerSecond ?? 5,
  );

  let statsCache: { value: Stats; expiresAt: number } | undefined;

  const app = new Hono();

  app.get('/healthz', (c) => c.text('ok'));

  app.get('/api/config', (c) => c.json({ timerSeconds }));

  app.post(
    '/api/drawings',
    async (c, next) => {
      const ip = clientIp(c);
      const clientId = c.req.header('x-client-id') ?? '';
      if (!ipLimiter.take(ip) || !clientLimiter.take(`${ip}|${clientId}`)) {
        log('WARNING', 'rate limit', { ip, clientId });
        return c.json({ error: 'Muitos envios seguidos. Espere alguns segundos.' }, 429);
      }
      await next();
    },
    bodyLimit({
      // JSON com o SVG escapado: folga sobre o limite do SVG em si.
      maxSize: Math.ceil(maxSvgBytes * 1.2) + 4096,
      onError: (c) => c.json({ error: 'Desenho grande demais.' }, 413),
    }),
    async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: 'JSON inválido.' }, 400);
      }
      const { svg, handle, clientId } = (body ?? {}) as Record<string, unknown>;
      if (typeof svg !== 'string' || !svg) return c.json({ error: 'Campo svg ausente.' }, 400);
      if (Buffer.byteLength(svg, 'utf8') > maxSvgBytes) {
        return c.json({ error: 'Desenho grande demais.' }, 413);
      }

      let cleanSvg: string;
      let png: Buffer;
      try {
        cleanSvg = sanitizeSvg(svg);
        png = renderPng(cleanSvg, pngWidth);
      } catch (err) {
        const reason = err instanceof InvalidSvgError ? err.message : 'SVG não renderizável.';
        log('WARNING', 'svg rejeitado', { reason, error: String(err) });
        return c.json({ error: reason }, 422);
      }

      const rawHandle = typeof handle === 'string' ? handle : '';
      const normalized = normalizeHandle(rawHandle);
      const createdAt = now();
      const id = createDrawingId(normalized, createdAt);
      await store.save(
        id,
        { svg: cleanSvg, png },
        {
          handle: normalized,
          handleOriginal: cleanOriginalHandle(rawHandle),
          clientId: typeof clientId === 'string' && CLIENT_ID_RE.test(clientId) ? clientId : '',
          createdAt: createdAt.toISOString(),
          excluded: false,
        },
      );
      statsCache = undefined;
      illustrator?.enqueue(id);
      log('INFO', 'desenho recebido', { id, handle: normalized, bytes: cleanSvg.length });
      return c.json({ id, handle: normalized }, 201);
    },
  );

  app.get('/api/stats', async (c) => {
    if (!statsCache || statsCache.expiresAt < Date.now()) {
      const records = await store.list();
      statsCache = {
        value: {
          drawings: records.length,
          participants: latestPerAuthor(records).length,
          updatedAt: new Date().toISOString(),
        },
        expiresAt: Date.now() + statsCacheMs,
      };
    }
    c.header('Cache-Control', 'no-store');
    return c.json(statsCache.value);
  });

  if (webRoot) {
    app.get('/telao', serveStatic({ root: webRoot, path: 'telao.html' }));
    app.use('/*', serveStatic({ root: webRoot }));
  }

  app.onError((err, c) => {
    log('ERROR', 'erro inesperado', { error: String(err), stack: err.stack, path: c.req.path });
    return c.json({ error: 'Erro interno. Tente de novo.' }, 500);
  });

  return app;
}

function clientIp(c: Context): string {
  // No Cloud Run, o primeiro item do X-Forwarded-For é o IP do cliente.
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
}
