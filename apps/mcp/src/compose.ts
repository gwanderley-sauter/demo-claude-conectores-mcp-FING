import sharp from 'sharp';
import {
  ANONYMOUS_HANDLE,
  computeLayout,
  FONT_FAMILY,
  InvalidSvgError,
  isDrawingId,
  LayoutError,
  renderPng,
  sanitizeSvg,
  type BoldLevel,
  type Box,
  type DrawingRecord,
  type LayoutShape,
  type Slot,
} from '@mosaico/shared';
import type { DrawingEnhancer } from './enhance.js';

export class ComposeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ComposeError';
  }
}

export const MAX_ART_SVG_CHARS = 200_000;
export const DRAWINGS_GROUP_ID = 'desenhos';
const PLACEHOLDER_PREFIX = 'mosaico-drawing-';
const TILE_CLIP_ID = 'mosaico-tile';
const MAX_EXPLICIT = 50;
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i;

export interface LayoutParams {
  shape: LayoutShape;
  /** Padrão: o canvas inteiro com 5% de margem. */
  area?: Box;
  word?: string;
  /** @ sob cada desenho (padrão: true). */
  labels?: boolean;
  labelColor?: string;
  /** Arredondamento do canto da célula, em fração do lado (0 a 0,5; padrão 0,06). */
  tileRadius?: number;
}

export interface ComposeInput {
  svg: string;
  layout?: LayoutParams;
  /** Desenhos do layout, nesta ordem (padrão: todos os aprovados não usados explicitamente). */
  drawingIds?: string[];
  trim: boolean;
  bold: BoldLevel;
  /** illustration (padrão): usa a ilustração do Claude quando existe; drawing: sempre o rabisco. */
  source?: 'illustration' | 'drawing';
  outputWidth?: number;
}

export interface Canvas {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export interface Composition {
  svg: string;
  /** SVG-fonte com os placeholders drawing:<id>, para guardar junto do PNG. */
  sourceSvg: string;
  png: Buffer;
  preview: Buffer;
  width: number;
  height: number;
  placed: number;
  /** Quantos entraram como ilustração; os demais usaram o rabisco melhorado. */
  illustrated: number;
  layout?: { shape: LayoutShape; cell: number; bbox: Box; count: number };
}

const escapeXml = (text: string) =>
  text.replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!,
  );

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/** Lê o tamanho do canvas da raiz <svg> (viewBox ou width/height numéricos). */
export function readCanvas(svg: string): Canvas {
  const tag = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag)?.[1];
  const viewBox = attr('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (
    viewBox?.length === 4 &&
    viewBox.every(Number.isFinite) &&
    viewBox[2]! > 0 &&
    viewBox[3]! > 0
  ) {
    return { minX: viewBox[0]!, minY: viewBox[1]!, width: viewBox[2]!, height: viewBox[3]! };
  }
  const width = Number(attr('width'));
  const height = Number(attr('height'));
  if (width > 0 && height > 0) return { minX: 0, minY: 0, width, height };
  throw new ComposeError('O <svg> precisa de viewBox (ou width e height numéricos).');
}

export const defaultArea = (canvas: Canvas): Box => ({
  x: canvas.minX + canvas.width * 0.05,
  y: canvas.minY + canvas.height * 0.05,
  width: canvas.width * 0.9,
  height: canvas.height * 0.9,
});

export function layoutFor(params: LayoutParams, canvas: Canvas, count: number) {
  try {
    return computeLayout({
      shape: params.shape,
      area: params.area ?? defaultArea(canvas),
      count,
      word: params.word,
    });
  } catch (err) {
    if (err instanceof LayoutError) throw new ComposeError(err.message);
    throw err;
  }
}

/** Desenho de um slot: imagem com canto arredondado e, opcionalmente, o @ embaixo. */
function tileGeometry(slot: Slot, labels: boolean) {
  const gap = slot.size * 0.06;
  const inner = slot.size - 2 * gap;
  const side = labels ? inner * 0.8 : inner;
  return {
    x: slot.x + (slot.size - side) / 2,
    y: slot.y + gap,
    side,
    labelY: slot.y + gap + side + inner * 0.15,
    labelSize: inner * 0.12,
  };
}

/** Resolução do PNG embutido: o tamanho que a célula terá no PNG final, em degraus de 64 px. */
const embedSize = (sideInOutputPx: number) =>
  Math.min(1024, Math.max(128, Math.ceil((sideInOutputPx * 1.2) / 64) * 64));

const dataUri = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

/**
 * Monta a composição: a arte do Claude (sanitizada) + os desenhos melhorados, que o
 * servidor posiciona pelo layout (dentro de <g id="desenhos"/>) ou nas tags
 * <image href="drawing:<id>"/> que o próprio Claude escreveu.
 */
export async function composeMosaic(
  input: ComposeInput,
  approved: DrawingRecord[],
  enhancer: DrawingEnhancer,
): Promise<Composition> {
  if (input.svg.length > MAX_ART_SVG_CHARS) {
    throw new ComposeError(`SVG grande demais (máx. ${MAX_ART_SVG_CHARS} caracteres).`);
  }
  const byId = new Map(approved.map((r) => [r.id, r]));
  const requireApproved = (id: string) => {
    if (!isDrawingId(id)) throw new ComposeError(`drawing_id inválido: ${id}`);
    const record = byId.get(id);
    if (!record) {
      throw new ComposeError(
        `${id} não está entre os aprovados (excluído, substituído por um envio mais novo ou inexistente).`,
      );
    }
    return record;
  };

  // 1) Placeholders drawing:<id> viram #âncoras, que o sanitizador preserva.
  const explicit: DrawingRecord[] = [];
  const marked = input.svg.replace(
    /(\s(?:xlink:)?href\s*=\s*)(["'])drawing:([^"']*)\2/gi,
    (_m, prefix: string, _q: string, id: string) => {
      explicit.push(requireApproved(id.trim()));
      return `${prefix}"#${PLACEHOLDER_PREFIX}${explicit.length - 1}"`;
    },
  );
  if (explicit.length > MAX_EXPLICIT) {
    throw new ComposeError(
      `Use no máximo ${MAX_EXPLICIT} <image href="drawing:…">; para todos os desenhos, use layout.`,
    );
  }

  let clean: string;
  try {
    clean = sanitizeSvg(marked, { filters: true });
  } catch (err) {
    if (err instanceof InvalidSvgError) throw new ComposeError(`SVG inválido: ${err.message}`);
    throw err;
  }
  const canvas = readCanvas(clean);
  const outputWidth = Math.round(input.outputWidth ?? Math.min(4000, Math.max(1600, canvas.width)));
  const scale = outputWidth / canvas.width;
  let illustrated = 0;
  /** Ilustração isolada quando existe; senão, o rabisco recortado e engrossado (em cartão). */
  const art = async (id: string, sidePx: number) => {
    const size = embedSize(sidePx);
    if (input.source !== 'drawing') {
      const png = await enhancer.illustration(id, size);
      if (png) {
        illustrated++;
        return { png, card: false };
      }
    }
    return {
      png: await enhancer.get(id, { trim: input.trim, bold: input.bold, size }),
      card: true,
    };
  };

  // 2) Desenhos posicionados pelo servidor.
  let layoutInfo: Composition['layout'];
  let tiles = '';
  if (input.layout) {
    const params = input.layout;
    const used = new Set(explicit.map((r) => r.id));
    const records = input.drawingIds?.length
      ? input.drawingIds.map(requireApproved)
      : approved.filter((r) => !used.has(r.id));
    if (records.length === 0) throw new ComposeError('Nenhum desenho aprovado para o layout.');

    const labels = params.labels ?? true;
    const labelColor = params.labelColor ?? '#1e1b2e';
    if (!SAFE_COLOR.test(labelColor)) throw new ComposeError(`label_color inválida: ${labelColor}`);
    const radius = Math.min(0.5, Math.max(0, params.tileRadius ?? 0.06));

    const layout = layoutFor(params, canvas, records.length);
    const parts = [
      `<defs><clipPath id="${TILE_CLIP_ID}" clipPathUnits="objectBoundingBox"><rect width="1" height="1" rx="${radius}" ry="${radius}"/></clipPath></defs>`,
    ];
    const arts = await Promise.all(
      records.map((r, i) => art(r.id, tileGeometry(layout.slots[i]!, labels).side * scale)),
    );
    records.forEach((record, i) => {
      const t = tileGeometry(layout.slots[i]!, labels);
      parts.push(
        `<image x="${fmt(t.x)}" y="${fmt(t.y)}" width="${fmt(t.side)}" height="${fmt(t.side)}" href="${dataUri(arts[i]!.png)}"${arts[i]!.card ? ` clip-path="url(#${TILE_CLIP_ID})"` : ''} preserveAspectRatio="xMidYMid meet"/>`,
      );
      if (labels && record.handle !== ANONYMOUS_HANDLE) {
        const label = `@${record.handle}`;
        parts.push(
          `<text x="${fmt(t.x + t.side / 2)}" y="${fmt(t.labelY)}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${fmt(t.labelSize)}" fill="${labelColor}">${escapeXml(label.length > 22 ? `${label.slice(0, 21)}…` : label)}</text>`,
        );
      }
    });
    tiles = parts.join('');
    layoutInfo = {
      shape: layout.shape,
      cell: layout.cell,
      bbox: layout.bbox,
      count: records.length,
    };
  }

  // 3) Encaixa os tiles em <g id="desenhos"> (o Claude controla o que fica por cima) ou no fim.
  let svg = clean;
  if (tiles) {
    const group = new RegExp(
      `<g\\b[^>]*\\sid="${DRAWINGS_GROUP_ID}"[^>]*?(?:/>|>([\\s\\S]*?)</g>)`,
    );
    svg = group.test(svg)
      ? svg.replace(group, () => `<g id="${DRAWINGS_GROUP_ID}">${tiles}</g>`)
      : svg.replace(/<\/svg>\s*$/, `${tiles}</svg>`);
  }

  // 4) Placeholders explícitos recebem o desenho melhorado em 1024 px.
  const explicitPngs = (await Promise.all(explicit.map((r) => art(r.id, 1024)))).map((a) => a.png);
  const anchor = new RegExp(`((?:xlink:)?href=")#${PLACEHOLDER_PREFIX}(\\d+)"`, 'g');
  const sourceSvg = clean.replace(
    anchor,
    (_m, p: string, i: string) => `${p}drawing:${explicit[Number(i)]!.id}"`,
  );
  svg = svg.replace(
    anchor,
    (_m, p: string, i: string) => `${p}${dataUri(explicitPngs[Number(i)]!)}"`,
  );

  const png = renderPng(svg, outputWidth);
  const preview = await sharp(png)
    .resize({ width: Math.min(900, outputWidth) })
    .png()
    .toBuffer();
  const { height = 0 } = await sharp(png).metadata();
  return {
    svg,
    sourceSvg,
    png,
    preview,
    width: outputWidth,
    height,
    placed: explicit.length + (layoutInfo?.count ?? 0),
    illustrated,
    layout: layoutInfo,
  };
}

/** Prévia barata do layout (sem desenhos): o canvas, a área e as células em cinza. */
export function renderLayoutPreview(canvas: Canvas, area: Box, slots: Slot[]): Buffer {
  const stroke = canvas.width / 400;
  const cells = slots
    .map(
      (s) =>
        `<rect x="${fmt(s.x + s.size * 0.06)}" y="${fmt(s.y + s.size * 0.06)}" width="${fmt(s.size * 0.88)}" height="${fmt(s.size * 0.88)}" rx="${fmt(s.size * 0.06)}" fill="#c9c2dc"/>`,
    )
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${canvas.minX} ${canvas.minY} ${canvas.width} ${canvas.height}" width="${canvas.width}" height="${canvas.height}"><rect x="${canvas.minX}" y="${canvas.minY}" width="${canvas.width}" height="${canvas.height}" fill="#f6f4fb"/><rect x="${fmt(area.x)}" y="${fmt(area.y)}" width="${fmt(area.width)}" height="${fmt(area.height)}" fill="none" stroke="#6911df" stroke-width="${fmt(stroke)}" stroke-dasharray="${fmt(stroke * 4)}"/>${cells}</svg>`;
  return renderPng(svg, Math.min(800, Math.max(300, canvas.width)));
}
