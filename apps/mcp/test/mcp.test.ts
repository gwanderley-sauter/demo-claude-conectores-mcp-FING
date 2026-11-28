import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDrawingId, FsDrawingStore, illustrationKey, renderPng } from '@mosaico/shared';
import { createMcpApp } from '../src/app.js';
import { trimToSquare } from '../src/enhance.js';
import { compactForClaude } from '../src/image.js';
import { buildMcpServer } from '../src/tools.js';

const svgFor = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000"><circle cx="500" cy="500" r="300" fill="none" stroke="${color}" stroke-width="40"/></svg>`;

describe('ferramentas MCP', () => {
  let dir: string;
  let store: FsDrawingStore;
  let client: Client;
  let minute = 0;

  async function addDrawing(handle: string, clientId: string, color = '#e11d48') {
    const createdAt = new Date(Date.UTC(2026, 10, 27, 19, minute++));
    const id = createDrawingId(handle, createdAt);
    const svg = svgFor(color);
    await store.save(
      id,
      { svg, png: renderPng(svg, 256) },
      {
        handle,
        handleOriginal: `@${handle}`,
        clientId,
        createdAt: createdAt.toISOString(),
        excluded: false,
      },
    );
    return id;
  }

  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
  const json = (result: CallToolResult) => {
    const part = result.content.find((c) => c.type === 'text');
    return JSON.parse(part && 'text' in part ? part.text : 'null');
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-mcp-'));
    store = new FsDrawingStore(dir, 'http://test/_dev/files');
    const server = buildMcpServer({
      store,
      signedUrlTtlSeconds: 3600,
      contactSheetPageSize: 3,
      contactSheetCell: 96,
      mosaicMaxWidth: 800,
      now: () => new Date('2026-11-27T20:00:00.000Z'),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'teste', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('expõe as nove ferramentas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'compose_mosaic',
      'create_scene',
      'exclude_drawing',
      'get_contact_sheet',
      'get_drawing',
      'get_scene',
      'list_drawings',
      'preview_layout',
      'render_mosaic',
    ]);
  });

  it('lista o último envio de cada pessoa e esconde excluídos', async () => {
    await addDrawing('ana', 'device-a');
    const anaV2 = await addDrawing('ana', 'device-a', '#22c55e');
    const bia = await addDrawing('bia', 'device-b');
    await addDrawing('anonimo', 'device-c');

    let list = json(await call('list_drawings'));
    expect(list.total).toBe(3);
    expect(list.drawings.map((d: { handle: string }) => d.handle)).toEqual([
      '@ana',
      '@bia',
      'anônimo',
    ]);
    expect(list.drawings[0].drawing_id).toBe(anaV2);

    await call('exclude_drawing', { drawing_id: bia, reason: 'teste' });
    list = json(await call('list_drawings'));
    expect(list.total).toBe(2);
    expect(list.excluded_hidden).toBe(1);

    list = json(await call('list_drawings', { include_excluded: true, all_versions: true }));
    expect(list.total).toBe(4);

    list = json(await call('list_drawings', { with_urls: true }));
    expect(list.drawings[0].png_url).toBe(`http://test/_dev/files/desenhos/${anaV2}.png`);
  });

  it('get_drawing devolve miniatura visível e URLs', async () => {
    const id = await addDrawing('carla', 'device-c');
    const result = await call('get_drawing', { drawing_id: id });
    const img = result.content.find((c) => c.type === 'image');
    expect(img && 'data' in img && Buffer.from(img.data, 'base64').subarray(1, 4).toString()).toBe(
      'PNG',
    );
    expect(json(result)).toMatchObject({ handle: '@carla', excluded: false });
    expect(json(result).svg_url).toContain(`${id}.svg`);
  });

  it('erros viram isError, sem derrubar o servidor', async () => {
    expect((await call('get_drawing', { drawing_id: '../../etc/passwd' })).isError).toBe(true);
    expect(
      (await call('exclude_drawing', { drawing_id: 'x_20261127T190000000Z-abcd', reason: 'x' }))
        .isError,
    ).toBe(true);
    expect((await call('render_mosaic')).isError).toBe(true);
  });

  it('exclude_drawing é reversível', async () => {
    const id = await addDrawing('duda', 'device-d');
    await call('exclude_drawing', { drawing_id: id, reason: 'engano' });
    expect((await store.get(id))?.excluded).toBe(true);
    await call('exclude_drawing', { drawing_id: id, reason: 'engano', restore: true });
    expect((await store.get(id))?.excluded).toBe(false);
  });

  it('get_contact_sheet pagina e numera', async () => {
    for (const h of ['a1', 'a2', 'a3', 'a4']) await addDrawing(h, `device-${h}`);
    const p1 = await call('get_contact_sheet');
    expect(p1.content.some((c) => c.type === 'image')).toBe(true);
    expect(json(p1)).toMatchObject({ page: 1, total_pages: 2, total_drawings: 4 });
    const p2 = json(await call('get_contact_sheet', { page: 2 }));
    expect(p2.items).toEqual([expect.objectContaining({ n: 4, handle: '@a4' })]);
    expect((await call('get_contact_sheet', { page: 3 })).isError).toBe(true);
  });

  it('render_mosaic grava o PNG em mosaicos/ e devolve URL + prévia', async () => {
    await addDrawing('eva', 'device-e');
    const excluded = await addDrawing('feio', 'device-f');
    await addDrawing('gil', 'device-g');
    await call('exclude_drawing', { drawing_id: excluded, reason: 'impróprio' });

    const result = await call('render_mosaic', { title: 'Teste' });
    const info = json(result);
    expect(info.drawings).toBe(2);
    expect(info.object).toBe('mosaicos/mosaico_20261127T200000000Z.png');
    expect(info.mosaic_url).toBe(`http://test/_dev/files/${info.object}`);
    expect(result.content[0]?.type).toBe('image');
  });

  const ART =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#372560"/><g id="desenhos"/><text x="800" y="80" text-anchor="middle" font-family="DM Sans" font-weight="700" font-size="60" fill="#fff">Mosaico</text></svg>';

  it('compose_mosaic encaixa os aprovados pelo layout e grava PNG + SVG-fonte', async () => {
    await addDrawing('eva', 'device-e');
    const excluded = await addDrawing('feio', 'device-f');
    await addDrawing('gil', 'device-g');
    await call('exclude_drawing', { drawing_id: excluded, reason: 'impróprio' });

    const result = await call('compose_mosaic', {
      svg: ART,
      layout: { shape: 'grid', area: { x: 100, y: 150, width: 1400, height: 700 } },
      bold: 2,
    });
    expect(result.isError).toBeFalsy();
    const info = json(result);
    expect(info.drawings).toBe(2);
    expect(info.object).toBe('mosaicos/composicao_20261127T200000000Z.png');
    expect(info.mosaic_url).toBe(`http://test/_dev/files/${info.object}`);
    expect(info.width).toBe(1600);
    expect(info.layout).toMatchObject({ shape: 'grid', count: 2 });
    expect(result.content[0]?.type).toBe('image');

    const png = await readFile(join(dir, info.object));
    expect((await sharp(png).metadata()).width).toBe(1600);
    const source = await readFile(join(dir, 'mosaicos/composicao_20261127T200000000Z.svg'), 'utf8');
    expect(source).toContain('id="desenhos"');
    expect(source).not.toContain('data:image');
  });

  it('compose_mosaic aceita <image href="drawing:…"> e recusa desenho excluído', async () => {
    const ok = await addDrawing('eva', 'device-e');
    const bad = await addDrawing('feio', 'device-f');
    await call('exclude_drawing', { drawing_id: bad, reason: 'impróprio' });
    const art = (id: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><image href="drawing:${id}" x="100" y="100" width="600" height="600"/></svg>`;

    const result = await call('compose_mosaic', { svg: art(ok) });
    expect(json(result).drawings).toBe(1);
    const source = await readFile(join(dir, 'mosaicos/composicao_20261127T200000000Z.svg'), 'utf8');
    expect(source).toContain(`drawing:${ok}`);

    const refused = await call('compose_mosaic', { svg: art(bad) });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain('não está entre os aprovados');
  });

  it('compose_mosaic sanitiza a arte e exige desenhos', async () => {
    await addDrawing('eva', 'device-e');
    const evil =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" onload="alert(1)"><script>alert(1)</script><image href="https://evil.example/x.png" width="10" height="10"/><g id="desenhos"/></svg>';
    const result = await call('compose_mosaic', { svg: evil, layout: { shape: 'circle' } });
    expect(result.isError).toBeFalsy();
    const source = await readFile(join(dir, 'mosaicos/composicao_20261127T200000000Z.svg'), 'utf8');
    expect(source).not.toMatch(/script|onload|evil\.example/);

    const empty = await call('compose_mosaic', { svg: ART });
    expect(empty.isError).toBe(true);
    const noBox = await call('compose_mosaic', {
      svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      layout: { shape: 'grid' },
    });
    expect(noBox.isError).toBe(true);
  });

  it('preview_layout mostra as células sem precisar de desenhos', async () => {
    const result = await call('preview_layout', { shape: 'word', word: 'FING', count: 60 });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.type).toBe('image');
    const info = json(result);
    expect(info.count).toBe(60);
    expect(info.cell).toBeGreaterThan(0);
    expect((await call('preview_layout', { shape: 'word', count: 10 })).isError).toBe(true);
  });
});

describe('ilustrações no MCP', () => {
  let dir: string;
  let store: FsDrawingStore;
  let client: Client;
  let minute = 0;

  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
  const json = (result: CallToolResult) => {
    const part = result.content.find((c) => c.type === 'text');
    return JSON.parse(part && 'text' in part ? part.text : 'null');
  };

  async function addDrawing(handle: string) {
    const createdAt = new Date(Date.UTC(2026, 10, 27, 19, minute++));
    const id = createDrawingId(handle, createdAt);
    const svg = svgFor('#e11d48');
    await store.save(
      id,
      { svg, png: renderPng(svg, 256) },
      {
        handle,
        handleOriginal: `@${handle}`,
        clientId: `device-${handle}`,
        createdAt: createdAt.toISOString(),
        excluded: false,
      },
    );
    return id;
  }

  async function addIllustration(id: string, status: 'done' | 'flagged' | 'failed') {
    const info = { status, subject: 'um sol', reason: status === 'done' ? undefined : 'teste' };
    await store.saveFile(illustrationKey(id, 'json'), Buffer.from(JSON.stringify(info)), '');
    if (status === 'done') {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#FFC845"/></svg>';
      await store.saveFile(illustrationKey(id, 'png'), renderPng(svg, 256, null), 'image/png');
    }
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-mcp-ill-'));
    store = new FsDrawingStore(dir, 'http://test/_dev/files');
    const server = buildMcpServer({
      store,
      signedUrlTtlSeconds: 3600,
      contactSheetCell: 96,
      now: () => new Date('2026-11-27T20:00:00.000Z'),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'teste', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('list_drawings e get_contact_sheet mostram o status da ilustração', async () => {
    const a = await addDrawing('ana');
    const b = await addDrawing('bia');
    const c = await addDrawing('caio');
    await addDrawing('duda');
    await addIllustration(a, 'done');
    await addIllustration(b, 'flagged');
    await addIllustration(c, 'failed');

    const list = json(await call('list_drawings'));
    const byHandle = Object.fromEntries(
      list.drawings.map((d: { handle: string }) => [d.handle, d]),
    );
    expect(byHandle['@ana']).toMatchObject({ illustration: 'pronta', subject: 'um sol' });
    expect(byHandle['@bia']).toMatchObject({
      illustration: 'sinalizada',
      illustration_note: 'teste',
    });
    expect(byHandle['@caio'].illustration).toBe('falhou');
    expect(byHandle['@duda'].illustration).toBe('pendente');

    const sheet = await call('get_contact_sheet');
    expect(sheet.content[0]?.type).toBe('image');
    expect(json(sheet).items[1]).toMatchObject({ handle: '@bia', illustration: 'sinalizada' });
  });

  it('compose_mosaic usa as ilustrações isoladas e cai para o rabisco quando falta', async () => {
    const a = await addDrawing('ana');
    await addDrawing('bia');
    await addIllustration(a, 'done');
    const art =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#372560"/><g id="desenhos"/></svg>';

    const result = await call('compose_mosaic', { svg: art, layout: { shape: 'grid' } });
    expect(result.isError).toBeFalsy();
    expect(json(result)).toMatchObject({ drawings: 2, illustrated: 1 });

    const onlyDrawings = await call('compose_mosaic', {
      svg: art,
      layout: { shape: 'grid' },
      source: 'drawing',
    });
    expect(json(onlyDrawings)).toMatchObject({ drawings: 2, illustrated: 0 });
  });
});

describe('trimToSquare', () => {
  it('recorta o branco e centraliza um traço que estava no canto', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000"><rect width="1000" height="1000" fill="#fff"/><rect x="40" y="40" width="300" height="200" fill="#e11d48"/></svg>';
    const out = await trimToSquare(renderPng(svg, 1000));
    const { width, height } = await sharp(out).metadata();
    expect(width).toBe(height);
    expect(width).toBeLessThan(400);
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => data[(y * info.width + x) * info.channels + 1]!;
    const mid = Math.floor(info.width / 2);
    expect(at(mid, mid)).toBeLessThan(100); // centro é o traço (vermelho, verde baixo)
    expect(at(2, 2)).toBeGreaterThan(240); // canto é margem branca
  });

  it('não mexe em imagem toda branca', async () => {
    const blank = renderPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#fff"/></svg>',
      100,
    );
    expect(await trimToSquare(blank)).toBe(blank);
  });
});

describe('compactForClaude', () => {
  it('cabe no orçamento de caracteres mesmo com imagem incompressível', async () => {
    const noise = await sharp(Buffer.from(randomBytes(800 * 800 * 3)), {
      raw: { width: 800, height: 800, channels: 3 },
    })
      .png()
      .toBuffer();
    const out = await compactForClaude(noise, 110_000);
    expect(Math.ceil(out.length / 3) * 4).toBeLessThanOrEqual(110_000);
    expect(out.subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('HTTP do MCP', () => {
  let dir: string;
  let baseUrl: string;
  let close: () => void;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-mcp-http-'));
    const app = createMcpApp({
      store: new FsDrawingStore(dir),
      secret: 'segredo-de-teste-123',
      signedUrlTtlSeconds: 60,
    });
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });

  afterEach(async () => {
    close();
    await rm(dir, { recursive: true, force: true });
  });

  const initialize = (path: string) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'teste', version: '0' },
        },
      }),
    });

  it('responde ao initialize no path com o segredo certo', async () => {
    const res = await initialize('/mcp/segredo-de-teste-123');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { serverInfo: { name: string }; instructions: string };
    };
    expect(body.result.serverInfo.name).toBe('mosaico-ao-vivo');
    expect(body.result.instructions).toContain('get_contact_sheet');
  });

  it('segredo errado ou ausente dá 404', async () => {
    expect((await initialize('/mcp/errado')).status).toBe(404);
    expect((await initialize('/mcp')).status).toBe(404);
    expect((await fetch(`${baseUrl}/`)).status).toBe(404);
  });

  it('GET no endpoint dá 405 (servidor stateless)', async () => {
    expect((await fetch(`${baseUrl}/mcp/segredo-de-teste-123`)).status).toBe(405);
  });
});
