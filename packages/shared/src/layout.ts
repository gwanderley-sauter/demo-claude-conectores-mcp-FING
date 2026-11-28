import { Resvg } from '@resvg/resvg-js';
import { FONT_FAMILY, FONT_OPTIONS } from './render.js';

export const LAYOUT_SHAPES = ['grid', 'circle', 'word'] as const;
export type LayoutShape = (typeof LAYOUT_SHAPES)[number];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Célula quadrada de um desenho: canto superior esquerdo e lado. */
export interface Slot {
  x: number;
  y: number;
  size: number;
}

export interface LayoutRequest {
  shape: LayoutShape;
  /** Região do canvas onde os desenhos entram (coordenadas do SVG da composição). */
  area: Box;
  count: number;
  /** Texto formado pelos desenhos quando shape = "word". */
  word?: string;
}

export interface Layout {
  shape: LayoutShape;
  /** Lado de cada célula. */
  cell: number;
  slots: Slot[];
  /** Caixa que envolve todas as células (útil para posicionar título e arte em volta). */
  bbox: Box;
}

export class LayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LayoutError';
  }
}

export const MAX_WORD_LENGTH = 12;

/**
 * Calcula onde cada desenho fica. O servidor posiciona; o Claude só cria a arte em volta,
 * para não ter de escrever (e errar) centenas de coordenadas ao vivo no palco.
 */
export function computeLayout(req: LayoutRequest): Layout {
  const { area, count } = req;
  if (count < 1) throw new LayoutError('Nenhum desenho para posicionar.');
  if (!(area.width > 0 && area.height > 0)) throw new LayoutError('A área precisa ter tamanho.');

  let cell: number;
  let slots: Slot[];
  if (req.shape === 'grid') ({ cell, slots } = gridLayout(area, count));
  else if (req.shape === 'circle') ({ cell, slots } = circleLayout(area, count));
  else ({ cell, slots } = wordLayout(area, count, req.word ?? ''));

  return { shape: req.shape, cell, slots, bbox: boundingBox(slots) };
}

function boundingBox(slots: Slot[]): Box {
  const x = Math.min(...slots.map((s) => s.x));
  const y = Math.min(...slots.map((s) => s.y));
  const right = Math.max(...slots.map((s) => s.x + s.size));
  const bottom = Math.max(...slots.map((s) => s.y + s.size));
  return { x: round(x), y: round(y), width: round(right - x), height: round(bottom - y) };
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Grade centralizada; escolhe o nº de colunas que deixa a célula maior. Última linha centralizada. */
function gridLayout(area: Box, n: number) {
  let best = { cols: 1, cell: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cell = Math.min(area.width / cols, area.height / rows);
    if (cell > best.cell) best = { cols, cell };
  }
  const { cols, cell } = best;
  const rows = Math.ceil(n / cols);
  const top = area.y + (area.height - rows * cell) / 2;
  const slots: Slot[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? n - row * cols : cols;
    const left = area.x + (area.width - inRow * cell) / 2;
    slots.push({
      x: round(left + (i % cols) * cell),
      y: round(top + row * cell),
      size: round(cell),
    });
  }
  return { cell: round(cell), slots };
}

/**
 * Disco: grade centrada recortada por um círculo, preenchida do centro para fora.
 * (Anéis de quadrados alinhados aos eixos se sobrepõem na diagonal; a grade nunca.)
 */
function circleLayout(area: Box, n: number) {
  const cx = area.x + area.width / 2;
  const cy = area.y + area.height / 2;
  const radius = Math.min(area.width, area.height) / 2;

  const cellsFor = (cell: number) => {
    const out: { x: number; y: number; d: number }[] = [];
    const k = Math.ceil(radius / cell);
    for (let j = -k; j <= k; j++) {
      for (let i = -k; i <= k; i++) {
        // Canto mais distante da célula dentro do círculo.
        const far = Math.hypot(Math.abs(i * cell) + cell / 2, Math.abs(j * cell) + cell / 2);
        if (far <= radius)
          out.push({
            x: cx + i * cell - cell / 2,
            y: cy + j * cell - cell / 2,
            d: Math.hypot(i, j),
          });
      }
    }
    return out;
  };

  const cell = searchLargestCell(radius * 2, n, (c) => cellsFor(c).length >= n);
  const slots = cellsFor(cell)
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((s) => ({ x: round(s.x), y: round(s.y), size: round(cell) }));
  return { cell: round(cell), slots };
}

/** Maior lado de célula (até `max`) que ainda satisfaz `fits`, por busca binária. */
function searchLargestCell(
  max: number,
  n: number,
  fits: (cell: number) => boolean,
  region = max * max,
): number {
  // Começa perto da resposta: célula que cobriria ~5% da região com n desenhos. Testar
  // células minúsculas custa milhões de amostras na máscara da palavra.
  let lo = Math.min(max, Math.sqrt((region * 0.05) / n));
  while (!fits(lo)) {
    lo /= 2;
    if (lo < max / 4000) throw new LayoutError('Desenhos demais para a área escolhida.');
  }
  let hi = max;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Os desenhos formam um texto (ex.: "FING"): renderiza a palavra em DM Sans Bold como
 * máscara e preenche com células as partes cobertas pelas letras.
 */
function wordLayout(area: Box, n: number, rawWord: string) {
  const word = rawWord.trim();
  if (!word) throw new LayoutError('shape "word" precisa de word (ex.: "FING").');
  if (word.length > MAX_WORD_LENGTH) {
    throw new LayoutError(`word deve ter até ${MAX_WORD_LENGTH} caracteres.`);
  }
  const text = escapeXml(word);
  const textEl = (attrs: string) =>
    `<text x="0" y="0" font-family="${FONT_FAMILY}" font-weight="700" font-size="1000"${attrs}>${text}</text>`;

  // 1) Mede a palavra.
  const probe = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${1000 * (word.length + 1)}" height="3000" viewBox="0 -1500 ${1000 * (word.length + 1)} 3000">${textEl('')}</svg>`,
    { font: FONT_OPTIONS },
  );
  const bb = probe.getBBox();
  if (!bb || bb.width <= 0 || bb.height <= 0) throw new LayoutError('Não consegui desenhar word.');

  // 2) Encaixa a palavra centralizada na área e rasteriza como máscara (alfa = letra).
  const k = Math.min(area.width / bb.width, area.height / bb.height);
  const tx = area.x + (area.width - bb.width * k) / 2 - bb.x * k;
  const ty = area.y + (area.height - bb.height * k) / 2 - bb.y * k;
  const maskWidth = 600;
  const scale = maskWidth / area.width;
  const mask = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${area.width}" height="${area.height}" viewBox="${area.x} ${area.y} ${area.width} ${area.height}"><g transform="translate(${tx} ${ty}) scale(${k})">${textEl(' fill="#000"')}</g></svg>`,
    { font: FONT_OPTIONS, fitTo: { mode: 'width', value: maskWidth } },
  ).render();
  const { width: mw, height: mh, pixels } = mask;

  const inside = (x: number, y: number) => {
    const px = Math.floor((x - area.x) * scale);
    const py = Math.floor((y - area.y) * scale);
    if (px < 0 || py < 0 || px >= mw || py >= mh) return false;
    return pixels[(py * mw + px) * 4 + 3]! > 127;
  };

  const word0 = {
    x: area.x + (area.width - bb.width * k) / 2,
    y: area.y + (area.height - bb.height * k) / 2,
  };
  const wordW = bb.width * k;
  const wordH = bb.height * k;

  // Célula entra se a maior parte dela (5 de 9 pontos de amostra) cai dentro das letras.
  const cellsFor = (cell: number): (Slot & { hits: number })[] => {
    const out: (Slot & { hits: number })[] = [];
    const cols = Math.floor(wordW / cell);
    const rows = Math.floor(wordH / cell);
    const ox = word0.x + (wordW - cols * cell) / 2;
    const oy = word0.y + (wordH - rows * cell) / 2;
    const q = cell / 3;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = ox + c * cell + cell / 2;
        const cy = oy + r * cell + cell / 2;
        let hits = 0;
        for (const dy of [-q, 0, q])
          for (const dx of [-q, 0, q]) if (inside(cx + dx, cy + dy)) hits++;
        if (hits >= 5) out.push({ x: ox + c * cell, y: oy + r * cell, size: cell, hits });
      }
    }
    return out;
  };

  const cell = searchLargestCell(
    Math.min(wordW, wordH),
    n,
    (c) => cellsFor(c).length >= n,
    wordW * wordH,
  );
  const all = cellsFor(cell);
  // Sobrou célula? Tira as da borda das letras (menos cobertas), que fazem menos falta que
  // um buraco no meio; no empate, espalha as retiradas para não abrir um vão contínuo.
  const spread = (i: number) => (i * 0.618034) % 1;
  const drop = new Set(
    all
      .map((s, i) => ({ i, hits: s.hits }))
      .sort((a, b) => a.hits - b.hits || spread(a.i) - spread(b.i))
      .slice(0, all.length - n)
      .map((e) => e.i),
  );
  const picked = all.filter((_, i) => !drop.has(i));
  return {
    cell: round(cell),
    slots: picked.map((s) => ({ x: round(s.x), y: round(s.y), size: round(s.size) })),
  };
}

const escapeXml = (text: string) =>
  text.replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!,
  );
