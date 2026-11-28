import { FONT_FAMILY } from './render.js';

export interface GridItem {
  /** PNG quadrado do desenho, já renderizado. */
  png: Uint8Array;
  /** Texto sob a célula (ex.: "@maria"). */
  label?: string;
  /** Selo no canto superior esquerdo (ex.: "12"), usado no contact sheet. */
  badge?: string;
  /** Miniatura no canto inferior direito (ex.: o rabisco original sob a ilustração). */
  inset?: Uint8Array;
}

export interface GridOptions {
  columns?: number;
  cellSize?: number;
  gap?: number;
  padding?: number;
  title?: string;
  subtitle?: string;
  background?: string;
  cellBackground?: string;
  textColor?: string;
  accentColor?: string;
}

export interface GridLayout {
  svg: string;
  width: number;
  height: number;
}

const escapeXml = (text: string) =>
  text.replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!,
  );

/**
 * Monta um SVG em grade a partir de PNGs (embutidos como data URI). Usado pelo
 * contact sheet de moderação e pelo mosaico final; o resultado vai para renderPng.
 */
export function composeGrid(items: GridItem[], options: GridOptions = {}): GridLayout {
  const columns = Math.max(1, options.columns ?? Math.ceil(Math.sqrt(items.length || 1)));
  const rows = Math.max(1, Math.ceil(items.length / columns));
  const cell = options.cellSize ?? 300;
  const gap = options.gap ?? Math.round(cell * 0.08);
  const padding = options.padding ?? Math.round(cell * 0.2);
  const labelHeight = items.some((i) => i.label) ? Math.round(cell * 0.16) : 0;
  const background = options.background ?? '#ffffff';
  const cellBackground = options.cellBackground ?? '#ffffff';
  const textColor = options.textColor ?? '#1e1b2e';
  const accent = options.accentColor ?? '#6911df';

  const width = padding * 2 + columns * cell + (columns - 1) * gap;
  // Título proporcional à largura total, para não sumir em grades com muitas colunas.
  const titleSize = Math.round(Math.max(cell * 0.24, width * 0.04));
  const subSize = Math.round(titleSize * 0.5);
  const titleHeight = options.title
    ? Math.round(titleSize * 1.5 + (options.subtitle ? subSize * 1.8 : 0))
    : 0;
  const height = padding * 2 + titleHeight + rows * (cell + labelHeight) + (rows - 1) * gap;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="${background}"/>`,
  ];

  if (options.title) {
    parts.push(
      `<text x="${width / 2}" y="${padding + titleSize}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${titleSize}" fill="${textColor}">${escapeXml(options.title)}</text>`,
    );
    if (options.subtitle) {
      parts.push(
        `<text x="${width / 2}" y="${padding + titleSize + subSize * 1.7}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${subSize}" fill="${accent}">${escapeXml(options.subtitle)}</text>`,
      );
    }
  }

  items.forEach((item, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const x = padding + col * (cell + gap);
    const y = padding + titleHeight + row * (cell + labelHeight + gap);
    const href = `data:image/png;base64,${Buffer.from(item.png).toString('base64')}`;

    parts.push(
      `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="${Math.round(cell * 0.04)}" fill="${cellBackground}" stroke="#e4e0ee" stroke-width="2"/>`,
      `<image x="${x}" y="${y}" width="${cell}" height="${cell}" href="${href}" preserveAspectRatio="xMidYMid meet"/>`,
    );

    if (item.inset) {
      const side = Math.round(cell * 0.34);
      const ix = x + cell - side - 4;
      const iy = y + cell - side - 4;
      parts.push(
        `<rect x="${ix - 2}" y="${iy - 2}" width="${side + 4}" height="${side + 4}" rx="4" fill="#ffffff" stroke="${accent}" stroke-width="2"/>`,
        `<image x="${ix}" y="${iy}" width="${side}" height="${side}" href="data:image/png;base64,${Buffer.from(item.inset).toString('base64')}" preserveAspectRatio="xMidYMid meet"/>`,
      );
    }

    if (item.badge) {
      const r = Math.round(cell * 0.11);
      parts.push(
        `<circle cx="${x + r + 4}" cy="${y + r + 4}" r="${r}" fill="${accent}"/>`,
        `<text x="${x + r + 4}" y="${y + r + 4 + r * 0.4}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${Math.round(r * 1.1)}" fill="#ffffff">${escapeXml(item.badge)}</text>`,
      );
    }

    if (item.label) {
      const size = Math.round(labelHeight * 0.62);
      parts.push(
        `<text x="${x + cell / 2}" y="${y + cell + labelHeight * 0.78}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="${size}" fill="${textColor}">${escapeXml(truncate(item.label, 22))}</text>`,
      );
    }
  });

  parts.push('</svg>');
  return { svg: parts.join(''), width, height };
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
