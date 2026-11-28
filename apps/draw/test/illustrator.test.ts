import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDrawingId,
  FsDrawingStore,
  illustrationKey,
  readIllustrationIndex,
  readIllustrationInfo,
  renderPng,
} from '@mosaico/shared';
import { createDrawApp } from '../src/app.js';
import {
  createAnthropicClient,
  finishIllustration,
  IllustrationError,
  Illustrator,
  parseIllustrationResponse,
  type IllustrateFn,
} from '../src/illustrator.js';

const DRAWING =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000"><rect width="1000" height="1000" fill="#fff"/><circle cx="500" cy="500" r="300" fill="none" stroke="#e11d48" stroke-width="40"/></svg>';
const ILLUSTRATION =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><circle cx="500" cy="500" r="380" fill="#6911DF" stroke="#1E1B2E" stroke-width="10"/><circle cx="420" cy="440" r="40" fill="#fff"/><circle cx="580" cy="440" r="40" fill="#fff"/><path d="M400 600 Q500 680 600 600" stroke="#1E1B2E" stroke-width="12" fill="none"/></svg>';
// Resposta "vazia" real do modelo: só a sombra no chão.
const ONLY_SHADOW =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><ellipse cx="500" cy="830" rx="230" ry="26" fill="#E9DDFF"/></svg>';

const ok = (svg = ILLUSTRATION) => ({ appropriate: true, reason: '', subject: 'um círculo', svg });

describe('finishIllustration', () => {
  it('sanitiza e gera PNG com fundo transparente', () => {
    const { svg, png } = finishIllustration(
      ILLUSTRATION.replace('<circle', '<script>alert(1)</script><circle'),
    );
    expect(svg).not.toContain('script');
    const { pixels, width } = new Resvg(svg, { fitTo: { mode: 'width', value: 100 } }).render();
    expect(pixels[3]).toBe(0); // canto transparente
    expect(pixels[(50 * width + 50) * 4 + 3]).toBe(255); // centro desenhado
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });

  it.each([
    ['vazio', ''],
    ['sem nada visível', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"/>'],
    ['só a sombra no chão', ONLY_SHADOW],
    // Resposta cortada real: o SVG parou no meio de uma tag.
    [
      'cortado no meio',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><circle cx="500" cy="500" r="300" fill="#6911DF"/><circle cx="400" cy="',
    ],
    ['só script', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script/></svg>'],
    ['sem viewBox', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>'],
    ['não é SVG', 'desculpe, não consigo'],
  ])('recusa SVG %s', (_name, svg) => {
    expect(() => finishIllustration(svg)).toThrow(IllustrationError);
  });
});

describe('parseIllustrationResponse', () => {
  it('lê o <meta> e o SVG cru, com aspas sem escape', () => {
    const out = parseIllustrationResponse(
      `<meta>{"appropriate": true, "reason": "", "subject": "um círculo"}</meta>\n${ILLUSTRATION}`,
    );
    expect(out).toMatchObject({ appropriate: true, subject: 'um círculo' });
    expect(out.svg).toBe(ILLUSTRATION);
    expect(() => finishIllustration(out.svg)).not.toThrow();
  });

  it('desenho impróprio vem sem SVG', () => {
    const out = parseIllustrationResponse(
      '<meta>{"appropriate": false, "reason": "ofensa", "subject": "texto"}</meta>',
    );
    expect(out).toMatchObject({ appropriate: false, reason: 'ofensa', svg: '' });
  });

  it('SVG cortado passa adiante para ser recusado; meta ausente ou inválida é erro', () => {
    const cut = parseIllustrationResponse(
      '<meta>{"appropriate": true, "subject": "x"}</meta><svg viewBox="0 0 10 10"><circle cy="',
    );
    expect(() => finishIllustration(cut.svg)).toThrow(IllustrationError);
    expect(() => parseIllustrationResponse(ILLUSTRATION)).toThrow(IllustrationError);
    expect(() => parseIllustrationResponse('<meta>{nada}</meta>')).toThrow(IllustrationError);
  });
});

describe('Illustrator', () => {
  let dir: string;
  let store: FsDrawingStore;
  let minute = 0;
  let illustrateCalls = 0;

  async function addDrawing(handle: string, at = new Date(Date.UTC(2026, 10, 27, 19, minute++))) {
    const id = createDrawingId(handle, at);
    await store.save(
      id,
      { svg: DRAWING, png: renderPng(DRAWING, 128) },
      {
        handle,
        handleOriginal: `@${handle}`,
        clientId: `device-${handle}`,
        createdAt: at.toISOString(),
        excluded: false,
      },
    );
    return id;
  }

  const run = async (illustrate: IllustrateFn, ids: string[]) => {
    const illustrator = new Illustrator(store, illustrate, { concurrency: 1 });
    ids.forEach((id) => illustrator.enqueue(id));
    await illustrator.idle();
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-ill-'));
    store = new FsDrawingStore(dir);
    illustrateCalls = 0;
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('grava SVG, PNG e status "done" com o assunto', async () => {
    const id = await addDrawing('ana');
    const illustrate = vi.fn<IllustrateFn>(async () => ok());
    await run(illustrate, [id]);

    expect(illustrate).toHaveBeenCalledOnce();
    const input = illustrate.mock.calls[0]![0];
    expect(input.subarray(1, 4).toString()).toBe('PNG');
    expect(await readIllustrationInfo(store, id)).toMatchObject({
      status: 'done',
      subject: 'um círculo',
      model: 'claude-opus-5-5',
    });
    expect(await store.readFile(illustrationKey(id, 'png'))).not.toBeNull();
    expect((await store.readFile(illustrationKey(id, 'svg')))!.toString()).toContain('#6911DF');
  });

  it('desenho impróprio ou recusado vira "flagged", sem ilustração', async () => {
    const bad = await addDrawing('bad');
    const refused = await addDrawing('ref');
    await run(async () => {
      return illustrateCalls++ === 0
        ? { appropriate: false, reason: 'ofensa', subject: 'texto', svg: '' }
        : { refused: true, reason: 'general_harms' };
    }, [bad, refused]);

    const infos = await readIllustrationIndex(store);
    expect(infos.get(bad)).toMatchObject({ status: 'flagged', reason: 'ofensa' });
    expect(infos.get(refused)?.status).toBe('flagged');
    expect(infos.get(refused)?.reason).toContain('general_harms');
    expect(await store.readFile(illustrationKey(bad, 'png'))).toBeNull();
  });

  it('ilustração vazia: pede de novo e aceita a segunda', async () => {
    const id = await addDrawing('retry');
    const illustrate = vi.fn<IllustrateFn>(async () =>
      illustrateCalls++ === 0 ? ok(ONLY_SHADOW) : ok(),
    );
    await run(illustrate, [id]);
    expect(illustrate).toHaveBeenCalledTimes(2);
    expect((await readIllustrationInfo(store, id))?.status).toBe('done');
  });

  it('SVG inválido duas vezes vira "failed" e não derruba a fila', async () => {
    const b = await addDrawing('b1');
    const c = await addDrawing('c1');
    await run(async () => {
      return illustrateCalls++ < 2 ? ok('<svg xmlns="http://www.w3.org/2000/svg"/>') : ok();
    }, [b, c]);

    const infos = await readIllustrationIndex(store);
    expect(infos.get(b)?.status).toBe('failed');
    expect(infos.get(c)?.status).toBe('done');
  });

  it('erro de API não condena o desenho: tenta de novo e só registra após 3 falhas', async () => {
    const id = await addDrawing('api');
    const illustrate = vi.fn<IllustrateFn>(async () => {
      throw new Error('400 sem workspace');
    });
    const illustrator = new Illustrator(store, illustrate, { concurrency: 1 });
    for (let attempt = 1; attempt <= 2; attempt++) {
      illustrator.enqueue(id);
      await illustrator.idle();
      expect(await readIllustrationInfo(store, id)).toBeNull();
    }
    illustrator.enqueue(id);
    await illustrator.idle();
    expect(await readIllustrationInfo(store, id)).toMatchObject({
      status: 'failed',
      reason: '400 sem workspace',
    });
    expect(illustrate).toHaveBeenCalledTimes(3);
  });

  it('a chave sem workspace usa ANTHROPIC_WORKSPACE_ID no cabeçalho', () => {
    const client = createAnthropicClient({
      ANTHROPIC_API_KEY: 'x',
      ANTHROPIC_WORKSPACE_ID: 'wrkspc_1',
    });
    expect(
      (client as unknown as { _options: { defaultHeaders?: Record<string, string> } })._options
        .defaultHeaders,
    ).toEqual({
      'anthropic-workspace-id': 'wrkspc_1',
    });
  });

  it('não ilustra o mesmo desenho duas vezes enquanto está na fila', async () => {
    const id = await addDrawing('dup');
    const illustrate = vi.fn<IllustrateFn>(async () => ok());
    const illustrator = new Illustrator(store, illustrate, { concurrency: 1 });
    illustrator.enqueue(id);
    illustrator.enqueue(id);
    await illustrator.idle();
    expect(illustrate).toHaveBeenCalledOnce();
  });

  it('sweep recupera só os antigos sem resultado e ignora excluídos', async () => {
    const now = new Date(Date.UTC(2026, 10, 27, 20, 0));
    const old = await addDrawing('velho', new Date(now.getTime() - 10 * 60_000));
    const fresh = await addDrawing('novo', new Date(now.getTime() - 30_000));
    const done = await addDrawing('feito', new Date(now.getTime() - 10 * 60_000));
    const excluded = await addDrawing('fora', new Date(now.getTime() - 10 * 60_000));
    await store.updateExclusion(excluded, { excluded: true, excludedReason: 'x' });
    await run(async () => ok(), [done]);

    const illustrate = vi.fn<IllustrateFn>(async () => ok());
    const illustrator = new Illustrator(store, illustrate, { now: () => now });
    expect(await illustrator.sweep()).toBe(1);
    await illustrator.idle();
    expect((await readIllustrationIndex(store)).has(old)).toBe(true);
    expect((await readIllustrationIndex(store)).has(fresh)).toBe(false);
  });

  it('a API do draw enfileira cada envio aceito', async () => {
    const enqueue = vi.fn();
    const app = createDrawApp({
      store,
      illustrator: { enqueue },
      timerSeconds: 120,
      statsCacheMs: 0,
      pngWidth: 64,
    });
    const res = await app.request('/api/drawings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-id': 'device-0001' },
      body: JSON.stringify({ svg: DRAWING, handle: '@ana' }),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(enqueue).toHaveBeenCalledWith(id);
  });
});
