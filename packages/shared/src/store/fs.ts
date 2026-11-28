import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DRAWINGS_PREFIX, drawingKey, isDrawingId } from '../drawing-id.js';
import type { DrawingMeta, DrawingRecord, DrawingStore, ExclusionPatch } from './types.js';

/**
 * Store em disco para desenvolvimento local e testes. Espelha o layout do bucket
 * (desenhos/<id>.svg|png) e guarda a metadata em desenhos/<id>.json.
 * As "signed URLs" apontam para a rota /_dev/files do servidor MCP.
 */
export class FsDrawingStore implements DrawingStore {
  constructor(
    readonly rootDir: string,
    private readonly filesBaseUrl = 'http://localhost:8081/_dev/files',
  ) {}

  async save(id: string, files: { svg: string; png: Uint8Array }, meta: DrawingMeta) {
    assertId(id);
    await mkdir(join(this.rootDir, DRAWINGS_PREFIX), { recursive: true });
    await Promise.all([
      writeFile(this.path(drawingKey(id, 'svg')), files.svg, 'utf8'),
      writeFile(this.path(drawingKey(id, 'png')), files.png),
      writeFile(this.metaPath(id), JSON.stringify(meta, null, 2), 'utf8'),
    ]);
  }

  async list(): Promise<DrawingRecord[]> {
    let names: string[];
    try {
      names = await readdir(join(this.rootDir, DRAWINGS_PREFIX));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const ids = names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5));
    const records = await Promise.all(ids.filter(isDrawingId).map((id) => this.get(id)));
    return records.filter((r): r is DrawingRecord => r !== null);
  }

  async get(id: string): Promise<DrawingRecord | null> {
    if (!isDrawingId(id)) return null;
    try {
      const meta = JSON.parse(await readFile(this.metaPath(id), 'utf8')) as DrawingMeta;
      return { id, ...meta };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async readSvg(id: string) {
    assertId(id);
    return readFile(this.path(drawingKey(id, 'svg')), 'utf8');
  }

  async readPng(id: string) {
    assertId(id);
    return readFile(this.path(drawingKey(id, 'png')));
  }

  async updateExclusion(id: string, patch: ExclusionPatch) {
    const record = await this.get(id);
    if (!record) return null;
    const { id: _id, ...meta } = record;
    const updated: DrawingMeta = { ...meta, ...patch };
    if (!patch.excluded) {
      delete updated.excludedReason;
      delete updated.excludedAt;
    }
    await writeFile(this.metaPath(id), JSON.stringify(updated, null, 2), 'utf8');
    return { id, ...updated };
  }

  async saveFile(key: string, data: Uint8Array) {
    const path = this.path(safeKey(key));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
    return key;
  }

  async readFile(key: string) {
    try {
      return await readFile(this.path(safeKey(key)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async listKeys(prefix: string) {
    try {
      const names = await readdir(join(this.rootDir, safeKey(prefix)));
      return names.map((n) => `${prefix}${n}`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  async signedUrl(key: string) {
    return `${this.filesBaseUrl}/${key}`;
  }

  private path(key: string) {
    return join(this.rootDir, key);
  }

  private metaPath(id: string) {
    return join(this.rootDir, DRAWINGS_PREFIX, `${id}.json`);
  }
}

/** Chaves de arquivo vêm do próprio servidor, mas nunca saem da raiz do store. */
function safeKey(key: string): string {
  if (key.split(/[\\/]/).some((part) => part === '..') || key.startsWith('/')) {
    throw new Error(`Chave inválida: ${key}`);
  }
  return key;
}

function assertId(id: string) {
  if (!isDrawingId(id)) throw new Error(`Id de desenho inválido: ${id}`);
}
