import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FsDrawingStore } from '@mosaico/shared';
import { createDrawApp } from '../src/app.js';

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000"><rect width="100%" height="100%" fill="#fff"/><path d="M100 100 L900 900" stroke="#e11d48" stroke-width="30"/></svg>';

describe('API do draw', () => {
  let dir: string;
  let store: FsDrawingStore;
  let app: ReturnType<typeof createDrawApp>;

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.request('/api/drawings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-id': 'device-0001', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-draw-'));
    store = new FsDrawingStore(dir);
    app = createDrawApp({ store, timerSeconds: 120, statsCacheMs: 0, pngWidth: 128 });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('aceita um desenho, normaliza o @ e grava SVG + PNG', async () => {
    const res = await post({ svg: SVG, handle: '@Maria.Silva', clientId: 'device-0001' });
    expect(res.status).toBe(201);
    const { id, handle } = (await res.json()) as { id: string; handle: string };
    expect(handle).toBe('maria.silva');
    expect(id.startsWith('maria.silva_')).toBe(true);

    const record = await store.get(id);
    expect(record).toMatchObject({
      handle: 'maria.silva',
      handleOriginal: '@Maria.Silva',
      clientId: 'device-0001',
      excluded: false,
    });
    expect((await store.readPng(id)).subarray(1, 4).toString()).toBe('PNG');
  });

  it('grava o SVG sanitizado', async () => {
    const evil = SVG.replace(
      '</svg>',
      '<script>alert(1)</script><image href="https://evil.example/x.png"/></svg>',
    );
    const res = await post({ svg: evil });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const saved = await store.readSvg(id);
    expect(saved).not.toMatch(/script|evil/);
  });

  it('sem @ vira anonimo e ignora clientId malformado', async () => {
    const res = await post({ svg: SVG, clientId: '<bad id>' });
    const { id, handle } = (await res.json()) as { id: string; handle: string };
    expect(handle).toBe('anonimo');
    expect((await store.get(id))?.clientId).toBe('');
  });

  it.each([
    ['JSON inválido', '{nope', 400],
    ['sem svg', { handle: 'x' }, 400],
    ['não-SVG', { svg: '<html><body>oi</body></html>' }, 422],
  ])('rejeita %s', async (_label, body, status) => {
    expect((await post(body)).status).toBe(status);
  });

  it('rejeita desenho acima do limite', async () => {
    app = createDrawApp({ store, timerSeconds: 120, maxSvgBytes: 1024 });
    const big = SVG.replace('</svg>', `<desc>${'x'.repeat(5000)}</desc></svg>`);
    expect((await post({ svg: big })).status).toBe(413);
  });

  it('limita envios seguidos do mesmo aparelho, sem travar outros aparelhos no mesmo IP', async () => {
    app = createDrawApp({
      store,
      timerSeconds: 120,
      pngWidth: 64,
      clientLimit: { capacity: 2, refillPerSecond: 0.001 },
    });
    const ip = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' };
    expect((await post({ svg: SVG }, ip)).status).toBe(201);
    expect((await post({ svg: SVG }, ip)).status).toBe(201);
    expect((await post({ svg: SVG }, ip)).status).toBe(429);
    expect((await post({ svg: SVG }, { ...ip, 'x-client-id': 'device-0002' })).status).toBe(201);
  });

  it('conta desenhos e participantes (último envio por aparelho)', async () => {
    await post({ svg: SVG, handle: 'ana', clientId: 'device-aaaa' });
    await post({ svg: SVG, handle: 'ana', clientId: 'device-aaaa' });
    await post({ svg: SVG, handle: 'bia', clientId: 'device-bbbb' });
    const stats = (await (await app.request('/api/stats')).json()) as Record<string, number>;
    expect(stats).toMatchObject({ drawings: 3, participants: 2 });
  });

  it('expõe config e healthcheck', async () => {
    expect(await (await app.request('/api/config')).json()).toEqual({ timerSeconds: 120 });
    expect(await (await app.request('/healthz')).text()).toBe('ok');
  });
});
