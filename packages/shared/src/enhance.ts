import { JSDOM } from 'jsdom';

const { window } = new JSDOM('');

/** Fator de espessura por nível de "traço mais grosso" (0 = original). */
export const BOLD_FACTORS = [1, 1.6, 2.2, 3] as const;
export type BoldLevel = 0 | 1 | 2 | 3;

const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'circle', 'ellipse', 'rect']);
const DOT_SHAPES = new Set(['rect', 'circle', 'ellipse']);
// Conteúdo de defs/pattern/clipPath não é traço desenhado pela pessoa.
const SKIP_INSIDE = new Set(['defs', 'pattern', 'clippath', 'mask', 'marker', 'symbol']);
// Ponto de spray: forma pequena e só com preenchimento. O fundo (1000×1000) nunca entra.
const MAX_DOT_SIZE = 30;

const declRe = (prop: string) => new RegExp(`(^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');

function readDecl(el: Element, prop: string): string | null {
  const m = declRe(prop).exec(el.getAttribute('style') ?? '');
  if (m) return m[2]!.trim();
  return el.getAttribute(prop);
}

function writeDecl(el: Element, prop: string, value: string) {
  const style = el.getAttribute('style');
  if (style && declRe(prop).test(style)) {
    el.setAttribute('style', style.replace(declRe(prop), `$1${prop}: ${value}`));
  } else {
    el.setAttribute(prop, value);
  }
}

function inherited(el: Element, prop: string): string | null {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const value = readDecl(node, prop);
    if (value !== null) return value;
  }
  return null;
}

const isPaint = (value: string | null) =>
  value !== null && value !== 'none' && value !== 'transparent';

const skipped = (el: Element) => {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (SKIP_INSIDE.has(node.localName.toLowerCase())) return true;
  }
  return false;
};

function dotSize(el: Element): number | null {
  const num = (name: string) => {
    const raw = el.getAttribute(name);
    // "100%" (fundo do Fabric) não é ponto de spray.
    if (raw === null || raw.includes('%')) return null;
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value : null;
  };
  const tag = el.localName;
  const size =
    tag === 'rect'
      ? Math.max(num('width') ?? Infinity, num('height') ?? Infinity)
      : tag === 'circle'
        ? 2 * (num('r') ?? Infinity)
        : 2 * Math.max(num('rx') ?? Infinity, num('ry') ?? Infinity);
  return size <= MAX_DOT_SIZE ? size : null;
}

/**
 * Engrossa os traços de um desenho, no vetor, para ele continuar legível quando
 * vira uma célula pequena do mosaico. Multiplica stroke-width (atributo ou style) e
 * engrossa pontos de spray com um contorno da própria cor. Recebe SVG já sanitizado.
 */
export function boldenSvg(svg: string, level: BoldLevel): string {
  const factor = BOLD_FACTORS[level];
  if (factor === 1) return svg;

  const doc = new window.DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) return svg;

  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (skipped(el)) continue;

    const own = readDecl(el, 'stroke-width');
    if (own !== null) {
      const width = Number.parseFloat(own);
      if (Number.isFinite(width)) writeDecl(el, 'stroke-width', String(round(width * factor)));
      continue;
    }
    if (!SHAPES.has(el.localName)) continue;

    const stroke = inherited(el, 'stroke');
    if (isPaint(stroke)) {
      // Traço sem largura declarada em lugar nenhum: o padrão do SVG é 1.
      if (inherited(el, 'stroke-width') === null) writeDecl(el, 'stroke-width', String(factor));
      continue;
    }

    if (!DOT_SHAPES.has(el.localName)) continue;
    const fill = inherited(el, 'fill') ?? '#000000';
    const size = dotSize(el);
    if (!isPaint(fill) || fill.startsWith('url(') || size === null) continue;
    writeDecl(el, 'stroke', fill);
    writeDecl(el, 'stroke-width', String(round(size * (factor - 1))));
    writeDecl(el, 'stroke-linejoin', 'round');
  }
  return new window.XMLSerializer().serializeToString(root);
}

const round = (n: number) => Math.round(n * 100) / 100;
