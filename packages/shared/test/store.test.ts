import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  composeGrid,
  createDrawingId,
  FsDrawingStore,
  latestPerAuthor,
  renderPng,
  type DrawingMeta,
  type DrawingRecord,
} from '@mosaico/shared';

const record = (over: Partial<DrawingRecord>): DrawingRecord => ({
  id: 'x',
  handle: 'anonimo',
  handleOriginal: '',
  clientId: '',
  createdAt: '2026-11-27T15:00:00.000Z',
  excluded: false,
  ...over,
});

describe('latestPerAuthor', () => {
  it('mantém o envio mais recente por aparelho, em ordem cronológica', () => {
    const result = latestPerAuthor([
      record({ id: 'a1', clientId: 'A', createdAt: '2026-11-27T15:00:00.000Z' }),
      record({ id: 'b1', clientId: 'B', createdAt: '2026-11-27T15:01:00.000Z' }),
      record({ id: 'a2', clientId: 'A', createdAt: '2026-11-27T15:02:00.000Z', excluded: true }),
    ]);
    expect(result.map((r) => r.id)).toEqual(['b1', 'a2']);
  });

  it('não agrupa anônimos sem aparelho, mas agrupa @ iguais sem aparelho', () => {
    const result = latestPerAuthor([
      record({ id: 'n1' }),
      record({ id: 'n2' }),
      record({ id: 'm1', handle: 'maria', createdAt: '2026-11-27T15:00:00.000Z' }),
      record({ id: 'm2', handle: 'maria', createdAt: '2026-11-27T15:05:00.000Z' }),
    ]);
    expect(result.map((r) => r.id).sort()).toEqual(['m2', 'n1', 'n2']);
  });
});

describe('FsDrawingStore', () => {
  let dir: string;
  let store: FsDrawingStore;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="40" fill="red"/></svg>';
  const meta = (handle: string): DrawingMeta => ({
    handle,
    handleOriginal: `@${handle}`,
    clientId: 'c1',
    createdAt: new Date().toISOString(),
    excluded: false,
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mosaico-'));
    store = new FsDrawingStore(dir, 'http://localhost:9999/_dev/files');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('grava, lista, lê e marca exclusão', async () => {
    expect(await store.list()).toEqual([]);
    const id = createDrawingId('maria');
    await store.save(id, { svg, png: renderPng(svg, 50) }, meta('maria'));

    const [listed] = await store.list();
    expect(listed).toMatchObject({ id, handle: 'maria', excluded: false });
    expect(await store.readSvg(id)).toBe(svg);
    expect((await store.readPng(id)).subarray(1, 4).toString()).toBe('PNG');

    const excluded = await store.updateExclusion(id, {
      excluded: true,
      excludedReason: 'teste',
      excludedAt: '2026-11-27T16:00:00.000Z',
    });
    expect(excluded).toMatchObject({ excluded: true, excludedReason: 'teste' });

    const restored = await store.updateExclusion(id, { excluded: false });
    expect(restored?.excluded).toBe(false);
    expect(restored?.excludedReason).toBeUndefined();
  });

  it('ignora ids inválidos sem tocar o disco', async () => {
    expect(await store.get('../../etc/passwd')).toBeNull();
    expect(await store.updateExclusion('../x', { excluded: true })).toBeNull();
    await expect(store.readSvg('../x')).rejects.toThrow(/inválido/);
  });

  it('salva arquivos gerados e devolve URL local', async () => {
    const key = await store.saveFile('mosaicos/m.png', new Uint8Array([1, 2, 3]), 'image/png');
    expect(await store.signedUrl(key, 60)).toBe('http://localhost:9999/_dev/files/mosaicos/m.png');
  });
});

describe('composeGrid', () => {
  it('gera grade renderizável com título, selos e rótulos', () => {
    const cell = renderPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="blue"/></svg>',
      64,
    );
    const items = Array.from({ length: 5 }, (_, i) => ({
      png: cell,
      label: `@pessoa${i} & <cia>`,
      badge: String(i + 1),
    }));
    const grid = composeGrid(items, {
      columns: 3,
      cellSize: 100,
      title: 'Mosaico',
      subtitle: 'FING',
    });
    expect(grid.width).toBeGreaterThan(300);
    expect(grid.svg).toContain('&amp; &lt;cia&gt;');
    const png = renderPng(grid.svg, grid.width);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });
});
