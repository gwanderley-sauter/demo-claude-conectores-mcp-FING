import { Resvg } from '@resvg/resvg-js';
import { fileURLToPath } from 'node:url';

export const FONT_FAMILY = 'DM Sans';

// Mesmo caminho relativo a partir de src/ (testes) e de dist/ (produção).
const FONT_DIR = fileURLToPath(new URL('../fonts/', import.meta.url));
const FONT_FILES = [`${FONT_DIR}DMSans-Regular.ttf`, `${FONT_DIR}DMSans-Bold.ttf`];

/** Fontes embutidas: só DM Sans existe no render (sem fontes do sistema). */
export const FONT_OPTIONS = {
  fontFiles: FONT_FILES,
  loadSystemFonts: false,
  defaultFontFamily: FONT_FAMILY,
};

/** Fração do quadro com algum pixel visível (alfa > 0), numa amostra de 64 px. */
export function visibleFraction(svg: string): number {
  const { pixels } = new Resvg(svg, {
    fitTo: { mode: 'width', value: 64 },
    font: FONT_OPTIONS,
  }).render();
  let visible = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 0) visible++;
  return visible / (pixels.length / 4);
}

/**
 * Renderiza um SVG (já sanitizado) em PNG com a largura pedida. Fundo branco por
 * padrão; null deixa transparente (ilustrações isoladas).
 */
export function renderPng(
  svg: string,
  width: number,
  background: string | null = '#ffffff',
): Buffer {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: Math.round(width) },
    ...(background ? { background } : {}),
    font: FONT_OPTIONS,
  });
  return resvg.render().asPng();
}
