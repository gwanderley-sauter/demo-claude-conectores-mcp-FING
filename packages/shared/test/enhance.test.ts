import { describe, expect, it } from 'vitest';
import { boldenSvg, renderPng, sanitizeSvg } from '@mosaico/shared';

const wrap = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000">${body}</svg>`;

describe('boldenSvg', () => {
  it('nível 0 devolve o SVG intacto', () => {
    const svg = wrap('<path d="M0 0 L10 10" stroke="#000" stroke-width="4"/>');
    expect(boldenSvg(svg, 0)).toBe(svg);
  });

  it('multiplica stroke-width em style (Fabric) e em atributo', () => {
    const out = boldenSvg(
      wrap(
        '<path style="stroke: rgb(0,0,0); stroke-width: 10; fill: none" d="M0 0 L10 10"/>' +
          '<line x1="0" y1="0" x2="5" y2="5" stroke="#f00" stroke-width="4"/>',
      ),
      2,
    );
    expect(out).toContain('stroke-width: 22');
    expect(out).toContain('stroke-width="8.8"');
  });

  it('largura herdada do grupo é multiplicada uma vez só', () => {
    const out = boldenSvg(
      wrap(
        '<g stroke="#000" stroke-width="10"><path d="M0 0 L9 9"/><circle r="5" cx="9" cy="9"/></g>',
      ),
      3,
    );
    expect(out.match(/stroke-width="30"/g)).toHaveLength(1);
  });

  it('traço sem largura declarada recebe o fator (padrão do SVG é 1)', () => {
    const out = boldenSvg(wrap('<path d="M0 0 L9 9" stroke="#000"/>'), 1);
    expect(out).toContain('stroke-width="1.6"');
  });

  it('engrossa pontos de spray e não toca no fundo', () => {
    const out = boldenSvg(
      wrap(
        '<rect x="0" y="0" width="100%" height="100%" fill="#ffffff"/>' +
          '<rect x="10" y="10" width="4" height="4" style="fill: rgb(37,99,235)"/>',
      ),
      2,
    );
    expect(out).toContain('stroke="rgb(37,99,235)"');
    expect(out).toContain('stroke-width="4.8"');
    expect(out.match(/stroke/g)).toHaveLength(3); // stroke, stroke-width, stroke-linejoin do ponto
  });

  it('resultado continua renderizável depois da sanitização', () => {
    const svg = sanitizeSvg(
      wrap(
        '<g transform="matrix(1 0 0 1 500 500)"><path style="stroke: rgb(220,38,38); stroke-width: 18; fill: none" d="M -100 0 Q 0 -100 100 0"/></g>',
      ),
    );
    expect(renderPng(boldenSvg(svg, 3), 128).length).toBeGreaterThan(100);
  });
});
