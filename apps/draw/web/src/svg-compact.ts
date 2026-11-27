// O Fabric repete em cada objeto declarações que já são o padrão do SVG. No spray,
// isso dá ~400 bytes por ponto; removê-las corta o payload pela metade no Wi-Fi do evento.
const DEFAULTS =
  '(?:stroke: none|stroke-width: 1|stroke-dasharray: none|stroke-dashoffset: 0|stroke-linecap: butt|stroke-linejoin: miter|stroke-miterlimit: 4|fill-rule: nonzero|opacity: 1)';
// Ancorado no início da declaração ("…" ou ;) para não pegar fill-opacity etc.
// Sem lookbehind: Safari antigo no iOS não suporta.
const DEFAULT_DECLARATION = new RegExp(`([";])\\s*${DEFAULTS}\\s*(?=;)`, 'g');

export function compactSvg(svg: string): string {
  return (
    svg
      .replace(DEFAULT_DECLARATION, '$1')
      .replace(/;(?:\s*;)+/g, ';')
      .replace(/style="\s*;\s*/g, 'style="')
      .replace(/ style="\s*"/g, '')
      .replace(/ rx="0" ry="0"/g, '')
      // Duas casas decimais bastam numa área de 1000×1000 (base64 não tem ".", então não é afetado).
      .replace(/(\d+\.\d{2})\d+/g, '$1')
      .replace(/>\s+</g, '><')
  );
}
