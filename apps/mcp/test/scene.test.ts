import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDrawingId,
  FsDrawingStore,
  illustrationKey,
  renderPng,
  sceneKey,
} from '@mosaico/shared';
import {
  finishScene,
  SceneDirector,
  SceneError,
  type SceneGenerateFn,
  type SceneRequest,
} from '../src/scene.js';
import { buildMcpServer } from '../src/tools.js';

const DRAWING =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000"><rect width="1000" height="1000" fill="#fff"/><circle cx="500" cy="500" r="300" fill="none" stroke="#e11d48" stroke-width="40"/></svg>';
const ILLUSTRATION =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><circle cx="500" cy="500" r="380" fill="#FFC845"/></svg>';

/** Cena válida: fundo inteiro + muitas formas. */
const sceneSvg = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1000"><rect width="1920" height="1000" fill="#372560"/>${Array.from(
    { length: 24 },
    (_, i) => `<circle cx="${80 + i * 75}" cy="500" r="30" fill="#FFC845"/>`,
  ).join('')}</svg>`;
const response = (svg = sceneSvg()) =>
  `<meta>{"title": "Festa", "story": "O sol sorri para o gato.", "interactions": ["sol sorri para o gato"]}</meta>\n${svg}`;

describe('finishScene', () => {
  it('aceita cena completa e lê o meta', () => {
    const { meta, svg } = finishScene(response());
    expect(meta).toEqual({
      title: 'Festa',
      story: 'O sol sorri para o gato.',
      interactions: ['sol sorri para o gato'],
    });
    expect(svg).toContain('viewBox="0 0 1920 1000"');
  });

  it.each([
    ['cortada', response(sceneSvg().slice(0, -30))],
    ['sem fundo', response(ILLUSTRATION)],
    ['sem meta', sceneSvg()],
    ['sem SVG', '<meta>{"title": "x"}</meta>'],
  ])('recusa cena %s', (_name, text) => {
    expect(() => finishScene(text)).toThrow(SceneError);
  });

  it('remove script da arte', () => {
    const { svg } = finishScene(response(sceneSvg().replace('<rect', '<script>x()</script><rect')));
    expect(svg).not.toContain('script');
  });
});

describe('SceneDirector e ferramentas de cena', () => {
  let dir: string;
  let store: FsDrawingStore;
  let minute = 0;

  async function addDrawing(handle: string, illustrated = true) {
    const createdAt = new Date(Date.UTC(2026, 10, 27, 19, minute++));
    const id = createDrawingId(handle, createdAt);
    await store.save(
      id,
      { svg: DRAWING, png: renderPng(DRAWING, 128) },
      {
        handle,
        handleOriginal: `@${handle}`,
        clientId: `device-${handle}`,
        createdAt: createdAt.toISOString(),
        excluded: false,
      },
    );
    if (illustrated) {
      const info = { status: 'done', subject: `coisa de ${handle}`, createdAt: '' };
      await store.saveFile(illustrationKey(id, 'json'), Buffer.from(JSON.stringify(info)), '');
      await store.saveFile(illustrationKey(id, 'svg'), Buffer.from(ILLUSTRATION), '');
      await store.saveFile(illustrationKey(id, 'png'), renderPng(ILLUSTRATION, 128, null), '');
    }
    return id;
  }

  const approved = async () => (await store.list()).sort((a, b) => a.id.localeCompare(b.id));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-cena-'));
    store = new FsDrawingStore(dir, 'http://test/_dev/files');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('gera a cena com as ilustrações de referência e grava PNG com créditos', async () => {
    const a = await addDrawing('ana');
    await addDrawing('bia');
    let request: SceneRequest | undefined;
    const director = new SceneDirector(store, async (req) => {
      request = req;
      return response();
    });

    const { status, job } = await director.start(await approved(), undefined, 'festa');
    expect(status.status).toBe('running');
    await job;

    expect(request!.elements).toEqual([
      expect.objectContaining({ n: 1, subject: 'coisa de ana', svg: ILLUSTRATION }),
      expect.objectContaining({ n: 2, subject: 'coisa de bia' }),
    ]);
    expect(request!.theme).toBe('festa');
    const done = await director.status(status.scene_id);
    expect(done).toMatchObject({ status: 'done', title: 'Festa', theme: 'festa' });
    expect(done!.drawings[0]!.drawing_id).toBe(a);

    const png = await store.readFile(sceneKey(status.scene_id, 'png'));
    const meta = await sharp(png!).metadata();
    expect(meta.width).toBe(1920);
    expect(meta.height).toBeGreaterThan(1000); // cena + faixa de créditos
  });

  it('cena ruim: pede de novo uma vez; duas ruins viram "failed"', async () => {
    await addDrawing('ana');
    await addDrawing('bia');
    const generate = vi
      .fn<SceneGenerateFn>()
      .mockResolvedValueOnce(response(ILLUSTRATION))
      .mockResolvedValueOnce(response());
    const director = new SceneDirector(store, generate);
    const first = await director.start(await approved());
    await first.job;
    expect(generate).toHaveBeenCalledTimes(2);
    expect((await director.status(first.status.scene_id))?.status).toBe('done');

    const bad = new SceneDirector(store, async () => response(ILLUSTRATION));
    const second = await bad.start(await approved());
    await second.job;
    expect(await bad.status(second.status.scene_id)).toMatchObject({ status: 'failed' });
  });

  it('só aceita desenhos aprovados com ilustração pronta', async () => {
    await addDrawing('ana');
    const pending = await addDrawing('bia', false);
    const director = new SceneDirector(store, async () => response());
    await expect(director.start(await approved(), [pending])).rejects.toThrow(SceneError);
    // Só um pronto: cena precisa de pelo menos 2.
    await expect(director.start(await approved())).rejects.toThrow(SceneError);
  });

  it('cena "running" antiga vira "failed" por expiração', async () => {
    await addDrawing('ana');
    await addDrawing('bia');
    let clock = new Date('2026-11-27T20:00:00Z');
    const director = new SceneDirector(store, () => new Promise(() => undefined), {
      now: () => clock,
    });
    const { status } = await director.start(await approved());
    expect((await director.status(status.scene_id))?.status).toBe('running');
    clock = new Date('2026-11-27T20:30:00Z');
    expect(await director.status(status.scene_id)).toMatchObject({ status: 'failed' });
  });

  it('create_scene e get_scene pelo MCP', async () => {
    await addDrawing('ana');
    await addDrawing('bia');
    const scene = new SceneDirector(store, async () => response());
    const server = buildMcpServer({ store, signedUrlTtlSeconds: 3600, scene });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as CallToolResult;
    const json = (r: CallToolResult) => {
      const part = r.content.find((c) => c.type === 'text');
      return JSON.parse(part && 'text' in part ? part.text : 'null');
    };

    const created = json(await call('create_scene', { theme: 'festa' }));
    expect(created).toMatchObject({ status: 'running', drawings: 2 });
    const result = await call('get_scene', { scene_id: created.scene_id, wait_seconds: 10 });
    expect(result.content[0]?.type).toBe('image');
    expect(json(result)).toMatchObject({
      status: 'done',
      story: 'O sol sorri para o gato.',
      scene_url: `http://test/_dev/files/${sceneKey(created.scene_id, 'png')}`,
    });
    expect((await call('get_scene', { scene_id: 'nada' })).isError).toBe(true);

    const noKey = buildMcpServer({ store, signedUrlTtlSeconds: 3600 });
    const [ct2, st2] = InMemoryTransport.createLinkedPair();
    const client2 = new Client({ name: 't', version: '0' });
    await Promise.all([noKey.connect(st2), client2.connect(ct2)]);
    const refused = (await client2.callTool({
      name: 'create_scene',
      arguments: {},
    })) as CallToolResult;
    expect(refused.isError).toBe(true);
    await client.close();
    await client2.close();
  });
});
