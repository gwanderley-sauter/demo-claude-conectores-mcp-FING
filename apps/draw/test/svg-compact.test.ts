import { describe, expect, it } from 'vitest';
import { renderPng, sanitizeSvg } from '@mosaico/shared';
import { compactSvg } from '../web/src/svg-compact.js';

const FABRIC_SVG = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="1000" height="1000" viewBox="0 0 1000 1000" xml:space="preserve">
<desc>Created with Fabric.js 7.4.0</desc>
<rect x="0" y="0" width="100%" height="100%" fill="#ffffff"/>
<g transform="matrix(1 0 0 1 123.456789 67.891234)">
<rect style="stroke: none; stroke-width: 1; stroke-dasharray: none; stroke-linecap: butt; stroke-dashoffset: 0; stroke-linejoin: miter; stroke-miterlimit: 4; fill: rgb(14,165,233); fill-rule: nonzero; opacity: 1;" x="-1.6666666666666667" y="-1.6666666666666667" rx="0" ry="0" width="3.3333333333333335" height="3.3333333333333335"/>
</g>
<g transform="matrix(1 0 0 1 500 500)">
<path style="stroke: rgb(225,29,72); stroke-width: 20; stroke-dasharray: none; stroke-linecap: round; stroke-dashoffset: 0; stroke-linejoin: round; stroke-miterlimit: 10; fill: none; fill-rule: nonzero; opacity: 1;" d="M -100 0 Q 0 -100 100 0"/>
</g>
</svg>`;

describe('compactSvg', () => {
  it('remove só declarações padrão e arredonda números', () => {
    const out = compactSvg(FABRIC_SVG);
    expect(out.length).toBeLessThan(FABRIC_SVG.length * 0.7);
    expect(out).toContain('fill: rgb(14,165,233);');
    expect(out).toContain('stroke: rgb(225,29,72); stroke-width: 20;');
    expect(out).toContain('stroke-linecap: round;');
    expect(out).toContain('stroke-miterlimit: 10;');
    expect(out).toContain('matrix(1 0 0 1 123.45 67.89)');
    expect(out).not.toMatch(/; opacity: 1;|fill-rule|rx="0"|;\s*;/);
    expect(out).toContain('<rect style="fill: rgb(14,165,233);"');
  });

  it('não mexe em propriedades que só terminam com o nome de um padrão', () => {
    const svg = '<svg><rect style="fill: red; fill-opacity: 1; stroke-opacity: 1;"/></svg>';
    expect(compactSvg(svg)).toBe(svg);
  });

  it('continua passando pela sanitização e pelo render', () => {
    const png = renderPng(sanitizeSvg(compactSvg(FABRIC_SVG)), 64);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });
});
