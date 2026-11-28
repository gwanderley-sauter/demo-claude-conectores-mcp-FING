import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FsDrawingStore, renderPng } from '@mosaico/shared';
import { createMcpApp } from '../src/app.js';
import { createFileUrlSigner, withSelfSignedUrls } from '../src/file-urls.js';

describe('links assinados pelo MCP', () => {
  let dir: string;
  let store: FsDrawingStore;
  let base: string;
  let close: () => void;
  let clock = Date.UTC(2026, 10, 27, 20, 0);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-files-'));
    store = new FsDrawingStore(dir, 'http://nao-usar');
    const png = renderPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#f00"/></svg>',
      10,
    );
    await store.saveFile('mosaicos/cenas/cena_x.png', png, 'image/png');
    await store.saveFile('outros/segredo.png', png, 'image/png');
    clock = Date.UTC(2026, 10, 27, 20, 0);
    const signer = createFileUrlSigner(
      'segredo-do-conector-123',
      'http://placeholder',
      () => clock,
    );
    const app = createMcpApp({
      store: withSelfSignedUrls(store, signer),
      secret: 'segredo-do-conector-123',
      signedUrlTtlSeconds: 3600,
      fileSigner: signer,
    });
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });

  afterEach(async () => {
    close();
    await rm(dir, { recursive: true, force: true });
  });

  const local = (url: string) => url.replace('http://placeholder', base);

  it('serve o arquivo com link válido e o store devolve links do MCP', async () => {
    const signer = createFileUrlSigner(
      'segredo-do-conector-123',
      'http://placeholder',
      () => clock,
    );
    const wrapped = withSelfSignedUrls(store, signer);
    const url = await wrapped.signedUrl('mosaicos/cenas/cena_x.png', 3600);
    expect(url).toMatch(/^http:\/\/placeholder\/files\/mosaicos\/cenas\/cena_x\.png\?exp=\d+&sig=/);
    // Os outros métodos continuam funcionando no proxy.
    expect(await wrapped.readFile('mosaicos/cenas/cena_x.png')).not.toBeNull();

    const res = await fetch(local(url));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('recusa assinatura errada, link expirado e chave fora dos prefixos', async () => {
    const signer = createFileUrlSigner(
      'segredo-do-conector-123',
      'http://placeholder',
      () => clock,
    );
    const url = signer.url('mosaicos/cenas/cena_x.png', 60);
    expect((await fetch(local(url).replace(/sig=[^&]+/, 'sig=xyz'))).status).toBe(404);
    expect((await fetch(local(url).replace('cena_x', 'cena_y'))).status).toBe(404);

    const other = createFileUrlSigner('outro-segredo-qualquer', 'http://placeholder', () => clock);
    expect((await fetch(local(other.url('mosaicos/cenas/cena_x.png', 60)))).status).toBe(404);

    expect((await fetch(local(signer.url('outros/segredo.png', 60)))).status).toBe(404);
    expect(signer.verify('mosaicos/../outros/segredo.png', '9999999999', 'x')).toBe(false);

    clock += 61_000;
    expect((await fetch(local(url))).status).toBe(404);
  });
});
