import sharp from 'sharp';

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

/**
 * O claude.ai aceita ~150 mil caracteres por resultado de ferramenta. Desenhos são
 * cores chapadas, então PNG com paleta de 128 cores fica ~3× menor sem perda visível.
 * Se ainda passar do orçamento, reduz a imagem (pelo tamanho que falta) e tenta de novo.
 */
export async function compactForClaude(png: Buffer, maxBase64Chars = 110_000): Promise<Buffer> {
  if (base64Length(png.length) <= maxBase64Chars) return png;

  const { width = 0 } = await sharp(png).metadata();
  let targetWidth = width;
  let out = png;
  for (let attempt = 0; attempt < 6; attempt++) {
    const pipeline = sharp(png);
    if (targetWidth < width) pipeline.resize({ width: targetWidth });
    out = await pipeline.png({ palette: true, colors: 128, effort: 4 }).toBuffer();
    const size = base64Length(out.length);
    if (size <= maxBase64Chars) break;
    // Bytes crescem ~ com a área: encolhe a largura pela raiz da razão, com folga.
    targetWidth = Math.max(64, Math.floor(targetWidth * Math.sqrt(maxBase64Chars / size) * 0.95));
  }
  return out;
}
