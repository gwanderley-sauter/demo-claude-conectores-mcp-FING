import { Storage, type File } from '@google-cloud/storage';
import { DRAWINGS_PREFIX, drawingKey, isDrawingId } from '../drawing-id.js';
import type { DrawingMeta, DrawingRecord, DrawingStore, ExclusionPatch } from './types.js';

type CustomMetadata = Record<string, string | number | boolean | null | undefined>;

function toCustomMetadata(meta: DrawingMeta): Record<string, string> {
  return {
    handle: meta.handle,
    handle_original: meta.handleOriginal,
    client_id: meta.clientId,
    created_at: meta.createdAt,
    excluded: String(meta.excluded),
    ...(meta.excludedReason ? { excluded_reason: meta.excludedReason } : {}),
    ...(meta.excludedAt ? { excluded_at: meta.excludedAt } : {}),
  };
}

function fromCustomMetadata(id: string, file: File): DrawingRecord {
  const m = (file.metadata.metadata ?? {}) as CustomMetadata;
  const str = (key: string) => (m[key] == null ? undefined : String(m[key]));
  return {
    id,
    handle: str('handle') ?? id.slice(0, id.lastIndexOf('_')),
    handleOriginal: str('handle_original') ?? '',
    clientId: str('client_id') ?? '',
    createdAt: str('created_at') ?? file.metadata.timeCreated ?? '',
    excluded: str('excluded') === 'true',
    excludedReason: str('excluded_reason'),
    excludedAt: str('excluded_at'),
  };
}

/**
 * Store no bucket GCS. A metadata do desenho mora no objeto .svg (fonte da verdade);
 * o .png recebe uma cópia na gravação para facilitar a inspeção no console.
 */
export class GcsDrawingStore implements DrawingStore {
  private readonly bucket;

  constructor(bucketName: string, storage = new Storage()) {
    this.bucket = storage.bucket(bucketName);
  }

  async save(id: string, files: { svg: string; png: Uint8Array }, meta: DrawingMeta) {
    const metadata = { metadata: toCustomMetadata(meta), cacheControl: 'private, max-age=0' };
    await Promise.all([
      this.bucket.file(drawingKey(id, 'svg')).save(files.svg, {
        resumable: false,
        contentType: 'image/svg+xml',
        metadata,
      }),
      this.bucket.file(drawingKey(id, 'png')).save(Buffer.from(files.png), {
        resumable: false,
        contentType: 'image/png',
        metadata,
      }),
    ]);
  }

  async list(): Promise<DrawingRecord[]> {
    const [files] = await this.bucket.getFiles({ prefix: DRAWINGS_PREFIX });
    return files
      .filter((f) => f.name.endsWith('.svg'))
      .map((f) => ({ file: f, id: f.name.slice(DRAWINGS_PREFIX.length, -'.svg'.length) }))
      .filter(({ id }) => isDrawingId(id))
      .map(({ file, id }) => fromCustomMetadata(id, file));
  }

  async get(id: string): Promise<DrawingRecord | null> {
    if (!isDrawingId(id)) return null;
    const file = this.bucket.file(drawingKey(id, 'svg'));
    try {
      await file.getMetadata();
    } catch (err) {
      if ((err as { code?: number }).code === 404) return null;
      throw err;
    }
    return fromCustomMetadata(id, file);
  }

  async readSvg(id: string) {
    const [data] = await this.bucket.file(drawingKey(id, 'svg')).download();
    return data.toString('utf8');
  }

  async readPng(id: string) {
    const [data] = await this.bucket.file(drawingKey(id, 'png')).download();
    return data;
  }

  async updateExclusion(id: string, patch: ExclusionPatch) {
    if (!(await this.get(id))) return null;
    const file = this.bucket.file(drawingKey(id, 'svg'));
    // null remove a chave da metadata customizada no GCS.
    await file.setMetadata({
      metadata: {
        excluded: String(patch.excluded),
        excluded_reason: patch.excluded ? (patch.excludedReason ?? null) : null,
        excluded_at: patch.excluded ? (patch.excludedAt ?? null) : null,
      },
    });
    return fromCustomMetadata(id, file);
  }

  async saveFile(key: string, data: Uint8Array, contentType: string) {
    await this.bucket.file(key).save(Buffer.from(data), { resumable: false, contentType });
    return key;
  }

  async readFile(key: string) {
    try {
      const [data] = await this.bucket.file(key).download();
      return data;
    } catch (err) {
      if ((err as { code?: number }).code === 404) return null;
      throw err;
    }
  }

  async listKeys(prefix: string) {
    const [files] = await this.bucket.getFiles({ prefix });
    return files.map((f) => f.name);
  }

  async signedUrl(key: string, ttlSeconds: number) {
    const [url] = await this.bucket.file(key).getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + ttlSeconds * 1000,
    });
    return url;
  }
}
