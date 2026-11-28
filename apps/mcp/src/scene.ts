import type Anthropic from '@anthropic-ai/sdk';
import sharp from 'sharp';
import * as z from 'zod';
import {
  ANONYMOUS_HANDLE,
  ClaudeOutputError,
  composeGrid,
  createSceneId,
  DEFAULT_CLAUDE_MODEL,
  FONT_FAMILY,
  illustrationKey,
  InvalidSvgError,
  log,
  readIllustrationIndex,
  renderPng,
  responseText,
  sanitizeSvg,
  sceneKey,
  SCENE_ID_RE,
  splitMetaAndSvg,
  visibleFraction,
  type DrawingRecord,
  type DrawingStore,
} from '@mosaico/shared';
import { SCENE_SYSTEM_PROMPT } from './scene-prompt.js';

/** Quantos desenhos cabem numa cena redesenhada de uma vez. */
export const MAX_SCENE_ELEMENTS = 30;
/** Ilustração de referência maior que isto vai só como imagem (economiza tokens). */
const MAX_REFERENCE_SVG_CHARS = 8000;
const MAX_SCENE_SVG_CHARS = 150_000;
const SCENE_WIDTH = 1920;
const MAX_QUALITY_ATTEMPTS = 2;

export class SceneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SceneError';
  }
}

export interface SceneElement {
  n: number;
  subject: string;
  /** SVG da ilustração de referência; ausente quando grande demais. */
  svg?: string;
}

export interface SceneRequest {
  /** Folha com as ilustrações numeradas, para o modelo ver o conjunto. */
  sheet: Buffer;
  elements: SceneElement[];
  theme?: string;
}

/** Gera a cena e devolve o texto da resposta (<meta> + <svg>). */
export type SceneGenerateFn = (request: SceneRequest) => Promise<string>;

export function claudeScene(
  client: Anthropic,
  {
    model = DEFAULT_CLAUDE_MODEL,
    effort = 'high',
  }: { model?: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' } = {},
): SceneGenerateFn {
  return async ({ sheet, elements, theme }) => {
    const list = elements
      .map((e) =>
        e.svg
          ? `### ${e.n}. ${e.subject}\n${e.svg}`
          : `### ${e.n}. ${e.subject}\n(referência só na imagem)`,
      )
      .join('\n\n');
    // Saída longa (dezenas de milhares de tokens): streaming evita timeout de HTTP.
    const message = await client.beta.messages
      .stream({
        model,
        max_tokens: 64000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort },
        system: [{ type: 'text', text: SCENE_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: sheet.toString('base64') },
              },
              {
                type: 'text',
                text:
                  `A imagem mostra as ${elements.length} ilustrações numeradas. ` +
                  `Abaixo, o assunto e o SVG de referência de cada uma.\n\n${list}\n\n` +
                  (theme ? `Tema sugerido para a cena: ${theme}\n\n` : '') +
                  'Desenhe a cena única com todos esses elementos interagindo, seguindo o guia.',
              },
            ],
          },
        ],
      })
      .finalMessage();
    if (message.stop_reason === 'refusal') {
      throw new SceneError(
        `Modelo recusou a cena (${message.stop_details?.category ?? 'sem categoria'}).`,
      );
    }
    if (message.stop_reason === 'max_tokens') throw new SceneError('Cena cortada (max_tokens).');
    return responseText(message.content);
  };
}

const MetaSchema = z.object({
  title: z.string().default(''),
  story: z.string().default(''),
  interactions: z.array(z.string()).default([]),
});
export type SceneMeta = z.infer<typeof MetaSchema>;

/** Lê e valida a resposta: SVG completo, seguro, com fundo e conteúdo de verdade. */
export function finishScene(text: string): { meta: SceneMeta; svg: string } {
  let parsed: { meta: unknown; svg: string };
  try {
    parsed = splitMetaAndSvg(text);
  } catch (err) {
    if (err instanceof ClaudeOutputError) throw new SceneError(err.message);
    throw err;
  }
  const meta = MetaSchema.safeParse(parsed.meta);
  if (!meta.success) throw new SceneError('Bloco <meta> inválido.');
  const { svg } = parsed;
  if (!svg) throw new SceneError('Resposta sem SVG.');
  if (!/<\/svg>\s*$/i.test(svg)) throw new SceneError('SVG incompleto (sem </svg>).');
  if (svg.length > MAX_SCENE_SVG_CHARS) throw new SceneError('SVG grande demais.');
  let clean: string;
  try {
    clean = sanitizeSvg(svg, { filters: true });
  } catch (err) {
    if (err instanceof InvalidSvgError) throw new SceneError(err.message);
    throw err;
  }
  if (!/viewBox=/i.test(clean)) throw new SceneError('SVG sem viewBox.');
  const shapes = (clean.match(/<(path|circle|ellipse|rect|polygon|polyline|line|text)\b/g) ?? [])
    .length;
  // Cena com fundo: quase todo o quadro pintado e bem mais formas que uma ilustração isolada.
  if (shapes < 20 || visibleFraction(clean) < 0.6) {
    throw new SceneError('Cena vazia ou incompleta.');
  }
  return { meta: meta.data, svg: clean };
}

export interface SceneStatus {
  scene_id: string;
  status: 'running' | 'done' | 'failed';
  started_at: string;
  finished_at?: string;
  theme?: string;
  drawings: { drawing_id: string; handle: string; subject: string }[];
  title?: string;
  story?: string;
  interactions?: string[];
  error?: string;
}

const escapeXml = (text: string) =>
  text.replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!,
  );

/** Faixa de créditos sob a cena: os @ de quem está nela (em quantas linhas precisar). */
async function withCredits(scenePng: Buffer, handles: string[]): Promise<Buffer> {
  const names = handles.filter((h) => h !== ANONYMOUS_HANDLE).map((h) => `@${h}`);
  const text = names.length
    ? `Desenhado pela plateia do FING: ${names.join('  ·  ')}`
    : 'Desenhado pela plateia do FING';
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if ((line + ' ' + word).length > 150 && line) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  lines.push(line);
  const lineHeight = 30;
  const height = 24 + lines.length * lineHeight;
  const footer = renderPng(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SCENE_WIDTH}" height="${height}" viewBox="0 0 ${SCENE_WIDTH} ${height}"><rect width="${SCENE_WIDTH}" height="${height}" fill="#1E1B2E"/>${lines
      .map(
        (l, i) =>
          `<text x="${SCENE_WIDTH / 2}" y="${12 + (i + 0.75) * lineHeight}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="20" fill="#E9DDFF">${escapeXml(l)}</text>`,
      )
      .join('')}</svg>`,
    SCENE_WIDTH,
  );
  const { height: sceneHeight = 1000 } = await sharp(scenePng).metadata();
  return sharp({
    create: {
      width: SCENE_WIDTH,
      height: sceneHeight + height,
      channels: 3,
      background: '#1E1B2E',
    },
  })
    .composite([
      { input: scenePng, top: 0, left: 0 },
      { input: footer, top: sceneHeight, left: 0 },
    ])
    .png()
    .toBuffer();
}

/**
 * Cena única: roda em segundo plano (leva minutos) e grava o status em
 * mosaicos/cenas/<id>.json, para get_scene funcionar em qualquer instância.
 */
export class SceneDirector {
  constructor(
    private readonly store: DrawingStore,
    private readonly generate: SceneGenerateFn,
    private readonly options: { now?: () => Date; staleAfterMs?: number } = {},
  ) {}

  private now() {
    return this.options.now?.() ?? new Date();
  }

  /** Escolhe os desenhos, grava o status "running" e dispara a geração. */
  async start(approved: DrawingRecord[], drawingIds?: string[], theme?: string) {
    const illustrations = await readIllustrationIndex(this.store);
    const ready = approved.filter((r) => illustrations.get(r.id)?.status === 'done');
    let chosen: DrawingRecord[];
    if (drawingIds?.length) {
      const byId = new Map(ready.map((r) => [r.id, r]));
      const missing = drawingIds.filter((id) => !byId.has(id));
      if (missing.length) {
        throw new SceneError(
          `Sem ilustração pronta ou fora dos aprovados: ${missing.join(', ')}. Use list_drawings para ver o status.`,
        );
      }
      chosen = drawingIds.map((id) => byId.get(id)!);
    } else {
      // Sem escolha explícita: amostra espaçada entre os prontos (variedade de horários).
      const n = Math.min(ready.length, MAX_SCENE_ELEMENTS);
      chosen = Array.from({ length: n }, (_, i) => ready[Math.floor((i * ready.length) / n)]!);
    }
    if (chosen.length < 2)
      throw new SceneError('A cena precisa de pelo menos 2 desenhos ilustrados.');
    if (chosen.length > MAX_SCENE_ELEMENTS) {
      throw new SceneError(`No máximo ${MAX_SCENE_ELEMENTS} desenhos por cena.`);
    }

    const sceneId = createSceneId(this.now());
    const status: SceneStatus = {
      scene_id: sceneId,
      status: 'running',
      started_at: this.now().toISOString(),
      ...(theme ? { theme } : {}),
      drawings: chosen.map((r) => ({
        drawing_id: r.id,
        handle: r.handle,
        subject: illustrations.get(r.id)?.subject ?? '',
      })),
    };
    await this.save(status);
    const job = this.run(status);
    return { status, job };
  }

  /** Status atual; espera até waitMs por uma mudança enquanto estiver "running". */
  async status(sceneId: string, waitMs = 0): Promise<SceneStatus | null> {
    if (!SCENE_ID_RE.test(sceneId)) return null;
    const deadline = Date.now() + waitMs;
    for (;;) {
      const raw = await this.store.readFile(sceneKey(sceneId, 'json'));
      if (!raw) return null;
      const status = JSON.parse(raw.toString('utf8')) as SceneStatus;
      if (status.status !== 'running') return status;
      const staleAfter = this.options.staleAfterMs ?? 15 * 60_000;
      if (this.now().getTime() - Date.parse(status.started_at) > staleAfter) {
        return { ...status, status: 'failed', error: 'A geração expirou (instância reiniciada?).' };
      }
      if (Date.now() >= deadline) return status;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  private save(status: SceneStatus) {
    return this.store.saveFile(
      sceneKey(status.scene_id, 'json'),
      Buffer.from(JSON.stringify(status, null, 2)),
      'application/json',
    );
  }

  private async run(status: SceneStatus) {
    const started = Date.now();
    try {
      const request = await this.buildRequest(status);
      let scene: { meta: SceneMeta; svg: string } | undefined;
      for (let attempt = 1; !scene; attempt++) {
        try {
          scene = finishScene(await this.generate(request));
        } catch (err) {
          if (!(err instanceof SceneError) || attempt >= MAX_QUALITY_ATTEMPTS) throw err;
          log('WARNING', 'cena rejeitada, pedindo de novo', {
            scene_id: status.scene_id,
            error: err.message,
          });
        }
      }
      const png = await withCredits(
        renderPng(scene.svg, SCENE_WIDTH),
        status.drawings.map((d) => d.handle),
      );
      await this.store.saveFile(
        sceneKey(status.scene_id, 'svg'),
        Buffer.from(scene.svg),
        'image/svg+xml',
      );
      await this.store.saveFile(sceneKey(status.scene_id, 'png'), png, 'image/png');
      await this.save({
        ...status,
        status: 'done',
        finished_at: this.now().toISOString(),
        ...scene.meta,
      });
      log('INFO', 'cena pronta', { scene_id: status.scene_id, ms: Date.now() - started });
    } catch (err) {
      log('ERROR', 'cena falhou', { scene_id: status.scene_id, error: String(err) });
      await this.save({
        ...status,
        status: 'failed',
        finished_at: this.now().toISOString(),
        error: (err as Error).message.slice(0, 300),
      }).catch(() => undefined);
    }
  }

  private async buildRequest(status: SceneStatus): Promise<SceneRequest> {
    const files = await Promise.all(
      status.drawings.map(async (d) => ({
        png: await this.store.readFile(illustrationKey(d.drawing_id, 'png')),
        svg: (await this.store.readFile(illustrationKey(d.drawing_id, 'svg')))?.toString('utf8'),
      })),
    );
    const grid = composeGrid(
      files.map((f, i) => ({
        png: f.png ?? Buffer.alloc(0),
        badge: String(i + 1),
        label: status.drawings[i]!.subject,
      })),
      { columns: 6, cellSize: 200, background: '#f1eef8' },
    );
    return {
      sheet: renderPng(grid.svg, grid.width),
      theme: status.theme,
      elements: status.drawings.map((d, i) => {
        const svg = files[i]!.svg;
        return {
          n: i + 1,
          subject: d.subject,
          ...(svg && svg.length <= MAX_REFERENCE_SVG_CHARS ? { svg } : {}),
        };
      }),
    };
  }
}
