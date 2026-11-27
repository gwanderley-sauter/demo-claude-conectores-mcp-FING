import { Resvg } from '@resvg/resvg-js';
import { fileURLToPath } from 'node:url';

export const FONT_FAMILY = 'DM Sans';

// Mesmo caminho relativo a partir de src/ (testes) e de dist/ (produção).
const FONT_DIR = fileURLToPath(new URL('../fonts/', import.meta.url));
const FONT_FILES = [`${FONT_DIR}DMSans-Regular.ttf`, `${FONT_DIR}DMSans-Bold.ttf`];

/** Renderiza um SVG (já sanitizado) em PNG com a largura pedida e fundo branco. */
export function renderPng(svg: string, width: number): Buffer {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: Math.round(width) },
    background: '#ffffff',
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY },
  });
  return resvg.render().asPng();
}
