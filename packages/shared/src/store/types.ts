export interface DrawingMeta {
  /** @ normalizado (também presente no id). */
  handle: string;
  /** @ como foi digitado, limpo e truncado. */
  handleOriginal: string;
  /** Id aleatório do aparelho (localStorage); identifica reenvios da mesma pessoa. */
  clientId: string;
  /** ISO 8601. */
  createdAt: string;
  excluded: boolean;
  excludedReason?: string;
  excludedAt?: string;
}

export interface DrawingRecord extends DrawingMeta {
  id: string;
}

export type ExclusionPatch = Pick<DrawingMeta, 'excluded'> &
  Partial<Pick<DrawingMeta, 'excludedReason' | 'excludedAt'>>;

/** Acesso aos desenhos, independente de onde moram (GCS em produção, disco no dev). */
export interface DrawingStore {
  save(id: string, files: { svg: string; png: Uint8Array }, meta: DrawingMeta): Promise<void>;
  list(): Promise<DrawingRecord[]>;
  get(id: string): Promise<DrawingRecord | null>;
  readSvg(id: string): Promise<string>;
  readPng(id: string): Promise<Buffer>;
  updateExclusion(id: string, patch: ExclusionPatch): Promise<DrawingRecord | null>;
  /** Grava um arquivo gerado pelo servidor (ex.: mosaico) e devolve a chave do objeto. */
  saveFile(key: string, data: Uint8Array, contentType: string): Promise<string>;
  /** Lê um objeto gravado por chave; null se não existir. */
  readFile(key: string): Promise<Buffer | null>;
  /** Chaves de todos os objetos sob um prefixo (ex.: "ilustracoes/"). */
  listKeys(prefix: string): Promise<string[]>;
  /** URL temporária de leitura para um objeto (signed URL no GCS). */
  signedUrl(key: string, ttlSeconds: number): Promise<string>;
}
