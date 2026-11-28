import sharp, { type OutputInfo } from 'sharp';
import {
  boldenSvg,
  illustrationKey,
  renderPng,
  type BoldLevel,
  type DrawingStore,
} from '@mosaico/shared';

export interface EnhanceOptions {
  /** Recorta o espaço em branco e centraliza o traço num quadrado. */
  trim: boolean;
  /** Traço mais grosso: 0 (original) a 3. */
  bold: BoldLevel;
  /** Lado do PNG devolvido, em px. */
  size: number;
}

const WHITE = { r: 255, g: 255, b: 255 };
/** Margem em volta do traço depois do recorte, em fração do lado. */
const TRIM_MARGIN = 0.08;
/** Um rabisco minúsculo não vira uma célula gigante e pixelada: o recorte tem lado mínimo. */
const MIN_TRIM_FRACTION = 0.3;
const RENDER_SIZE = 1024;

/** Recorta o branco em volta e devolve um PNG quadrado com o traço centralizado. */
export async function trimToSquare(png: Buffer): Promise<Buffer> {
  const source = sharp(png).flatten({ background: WHITE });
  const { width: srcW = RENDER_SIZE, height: srcH = RENDER_SIZE } = await sharp(png).metadata();
  let trimmed: { data: Buffer; info: OutputInfo };
  try {
    trimmed = await source
      .trim({ background: '#ffffff', threshold: 24 })
      .png()
      .toBuffer({ resolveWithObject: true });
  } catch {
    return png; // imagem toda branca: nada a recortar
  }
  const { width, height } = trimmed.info;
  if (width >= srcW && height >= srcH) return png;

  const side = Math.round(
    Math.max(
      Math.max(width, height) * (1 + 2 * TRIM_MARGIN),
      Math.max(srcW, srcH) * MIN_TRIM_FRACTION,
    ),
  );
  return sharp({ create: { width: side, height: side, channels: 3, background: WHITE } })
    .composite([
      {
        input: trimmed.data,
        left: Math.round((side - width) / 2),
        top: Math.round((side - height) / 2),
      },
    ])
    .png()
    .toBuffer();
}

/**
 * Desenho melhorado para a composição. Cacheado em memória: no palco o Claude costuma
 * gerar 2 ou 3 versões da arte com os mesmos desenhos, e o recálculo é a parte cara.
 */
export class DrawingEnhancer {
  private readonly cache = new Map<string, Promise<Buffer>>();

  constructor(
    private readonly store: DrawingStore,
    private readonly maxEntries = 600,
  ) {}

  get(id: string, options: EnhanceOptions): Promise<Buffer> {
    const key = `${id}|${options.trim ? 1 : 0}|${options.bold}|${options.size}`;
    const hit = this.cache.get(key);
    if (hit) {
      // Reinsere para manter a ordem de uso (LRU simples sobre a ordem do Map).
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const pending = this.compute(id, options);
    pending.catch(() => this.cache.delete(key));
    this.cache.set(key, pending);
    if (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value!);
    return pending;
  }

  /**
   * Ilustração do Claude (fundo transparente) no tamanho pedido, ou null se ainda não
   * existe. Só o resultado encontrado vai para o cache: a ilustração pode chegar depois.
   */
  async illustration(id: string, size: number): Promise<Buffer | null> {
    const key = `${id}|ilustracao|${size}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const source = await this.store.readFile(illustrationKey(id, 'png'));
    if (!source) return null;
    const pending = sharp(source)
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ palette: true, colors: 256, effort: 4 })
      .toBuffer();
    pending.catch(() => this.cache.delete(key));
    this.cache.set(key, pending);
    if (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value!);
    return pending;
  }

  private async compute(id: string, { trim, bold, size }: EnhanceOptions): Promise<Buffer> {
    let png =
      bold > 0
        ? renderPng(boldenSvg(await this.store.readSvg(id), bold), RENDER_SIZE)
        : await this.store.readPng(id);
    if (trim) png = await trimToSquare(png);
    return sharp(png)
      .resize(size, size, { fit: 'contain', background: WHITE })
      .flatten({ background: WHITE })
      .png({ palette: true, colors: 128, effort: 4 })
      .toBuffer();
  }
}
