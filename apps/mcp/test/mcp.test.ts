import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDrawingId, FsDrawingStore, renderPng } from '@mosaico/shared';
import { createMcpApp } from '../src/app.js';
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

  it('expõe as cinco ferramentas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'exclude_drawing',
      'get_contact_sheet',
      'get_drawing',
      'list_drawings',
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
