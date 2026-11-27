import { describe, expect, it } from 'vitest';
import { InvalidSvgError, renderPng, sanitizeSvg } from '@mosaico/shared';

const wrap = (body: string, attrs = '') =>
  `<?xml version="1.0" encoding="UTF-8" standalone="no" ?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1000" height="1000" viewBox="0 0 1000 1000" ${attrs}>${body}</svg>`;

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('sanitizeSvg', () => {
  it('mantém um desenho do Fabric intacto o bastante para renderizar', () => {
    const svg = wrap(
      '<desc>Created with Fabric.js</desc><rect x="0" y="0" width="100%" height="100%" fill="#ffffff"></rect>' +
        '<g transform="matrix(1 0 0 1 500 500)"><path style="stroke: rgb(220,38,38); stroke-width: 18; fill: none; stroke-linecap: round;" d="M -100 0 Q 0 -100 100 0" /></g>',
    );
    const clean = sanitizeSvg(svg);
    expect(clean.startsWith('<svg')).toBe(true);
    expect(clean).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(clean).toContain('<path');
    expect(clean).not.toContain('<!DOCTYPE');
    const png = renderPng(clean, 64);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });

  it.each([
    ['<script>', '<script>alert(1)</script>', /<script/i],
    ['handler onload', '<rect width="10" height="10" onload="alert(1)"/>', /onload/i],
    ['handler onclick', '<circle r="5" onclick="alert(1)"/>', /onclick/i],
    ['foreignObject', '<foreignObject><div>oi</div></foreignObject>', /foreignObject|<div/i],
    [
      '<image> externo',
      '<image href="https://evil.example/x.png" width="10" height="10"/>',
      /evil/,
    ],
    ['xlink:href externo', '<image xlink:href="http://evil.example/x.png"/>', /evil/],
    ['data:svg em image', '<image href="data:image/svg+xml;base64,PHN2Zz4="/>', /svg\+xml/],
    ['link <a>', '<a href="https://evil.example"><rect width="5" height="5"/></a>', /evil|<a[\s>]/],
    ['<style>', '<style>@import url(https://evil.example/x.css);</style>', /evil|<style/],
    ['url() externo em style', '<rect style="fill: url(https://evil.example/p.svg#a)"/>', /evil/],
    ['url() externo em fill', '<rect fill="url(https://evil.example/p.svg#a)"/>', /evil/],
    ['<use> externo', '<use href="https://evil.example/s.svg#x"/>', /evil|<use/],
    ['animação', '<set attributeName="href" to="javascript:alert(1)"/>', /javascript|<set/],
    ['javascript: href', '<image href="javascript:alert(1)"/>', /javascript/],
  ])('remove %s', (_label, body, forbidden) => {
    expect(sanitizeSvg(wrap(body))).not.toMatch(forbidden);
  });

  it('mantém referências internas e imagens raster em data URI (PatternBrush)', () => {
    const svg = wrap(
      `<defs><pattern id="p1" width="10" height="10"><image href="${PNG_1PX}" width="10" height="10"/></pattern></defs>` +
        '<rect width="100" height="100" style="fill: url(#p1)"/>',
    );
    const clean = sanitizeSvg(svg);
    expect(clean).toContain('data:image/png;base64');
    expect(clean).toContain('url(#p1)');
    expect(() => renderPng(clean, 32)).not.toThrow();
  });

  it('descarta handler na raiz', () => {
    expect(sanitizeSvg(wrap('<rect/>', 'onload="alert(1)"'))).not.toMatch(/onload/);
  });

  it.each(['', 'hello', '<html><body>oi</body></html>', '<img src=x onerror=alert(1)>'])(
    'rejeita conteúdo sem SVG: %s',
    (input) => {
      expect(() => sanitizeSvg(input)).toThrow(InvalidSvgError);
    },
  );
});
