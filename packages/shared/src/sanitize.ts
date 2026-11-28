import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';

export class InvalidSvgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSvgError';
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
// O PatternBrush do Fabric exporta o padrão como <image> com PNG em data URI.
const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

const { window } = new JSDOM('');
const purify = createDOMPurify(window);

purify.addHook('uponSanitizeAttribute', (_node, data) => {
  const name = data.attrName.toLowerCase();
  const value = data.attrValue.trim();
  if (name === 'href' || name === 'xlink:href') {
    if (!value.startsWith('#') && !SAFE_DATA_IMAGE.test(value)) data.keepAttr = false;
  } else if (/url\s*\(/i.test(value)) {
    // Só referências internas (url(#id)); nada de recursos externos via atributo ou style.
    const urls = value.match(/url\s*\(\s*['"]?\s*([^'")\s]*)/gi) ?? [];
    if (urls.some((u) => !/url\s*\(\s*['"]?\s*#/i.test(u))) data.keepAttr = false;
  }
});

/**
 * Sanitiza um SVG enviado pela plateia: remove scripts, handlers on*, <foreignObject>,
 * estilos, animações, links e qualquer referência externa. Devolve XML serializado
 * com a raiz <svg> e o namespace correto, pronto para o render.
 */
// O DOMPurify parseia como HTML, e o parser só corrige a caixa de parte dos nomes SVG:
// <feDropShadow> sai como <fedropshadow>, que o resvg ignora, e o filtro inválido some
// com o elemento inteiro (ex.: um título com sombra desaparece).
const SVG_CAMEL_TAGS = [
  'feBlend',
  'feColorMatrix',
  'feComponentTransfer',
  'feComposite',
  'feConvolveMatrix',
  'feDiffuseLighting',
  'feDisplacementMap',
  'feDistantLight',
  'feDropShadow',
  'feFlood',
  'feFuncA',
  'feFuncB',
  'feFuncG',
  'feFuncR',
  'feGaussianBlur',
  'feImage',
  'feMerge',
  'feMergeNode',
  'feMorphology',
  'feOffset',
  'fePointLight',
  'feSpecularLighting',
  'feSpotLight',
  'feTile',
  'feTurbulence',
  'clipPath',
  'linearGradient',
  'radialGradient',
  'textPath',
];
const CAMEL_BY_LOWER = new Map(SVG_CAMEL_TAGS.map((t) => [t.toLowerCase(), t]));
const LOWER_TAG = new RegExp(`(</?)(${[...CAMEL_BY_LOWER.keys()].join('|')})(?=[\\s/>])`, 'g');

function restoreSvgTagCase(svg: string): string {
  return svg.replace(LOWER_TAG, (_m, open: string, tag: string) => open + CAMEL_BY_LOWER.get(tag)!);
}

export interface SanitizeOptions {
  /** Permite filtros SVG (sombra, desfoque). Usado na arte que o Claude escreve no compose_mosaic. */
  filters?: boolean;
}

export function sanitizeSvg(input: string, options: SanitizeOptions = {}): string {
  if (!/<svg[\s>]/i.test(input)) throw new InvalidSvgError('O conteúdo não é um SVG.');

  const fragment = purify.sanitize(input, {
    USE_PROFILES: { svg: true, svgFilters: options.filters ?? false },
    FORBID_TAGS: [
      'a',
      'foreignObject',
      'script',
      'style',
      'use',
      'animate',
      'animateMotion',
      'animateTransform',
      'set',
    ],
    RETURN_DOM_FRAGMENT: true,
  });

  const root = Array.from(fragment.childNodes).find(
    (node): node is Element =>
      node.nodeType === window.Node.ELEMENT_NODE && (node as Element).localName === 'svg',
  );
  if (!root || root.namespaceURI !== SVG_NS) {
    throw new InvalidSvgError('Nenhum elemento <svg> válido após a sanitização.');
  }
  return restoreSvgTagCase(new window.XMLSerializer().serializeToString(root));
}
