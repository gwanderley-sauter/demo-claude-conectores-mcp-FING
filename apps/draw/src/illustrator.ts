import type Anthropic from '@anthropic-ai/sdk';
import * as z from 'zod';
import {
  ClaudeOutputError,
  DEFAULT_CLAUDE_MODEL,
  illustrationKey,
  responseText,
  splitMetaAndSvg,
  InvalidSvgError,
  log,
  readIllustrationIndex,
  renderPng,
  sanitizeSvg,
  visibleFraction,
  type DrawingStore,
  type IllustrationInfo,
} from '@mosaico/shared';
import { ILLUSTRATION_SYSTEM_PROMPT, ILLUSTRATION_USER_PROMPT } from './illustration-prompt.js';

/** Metadados que o Claude devolve no bloco <meta> (JSON). */
const MetaSchema = z.object({
  appropriate: z.boolean(),
  reason: z.string().default(''),
  subject: z.string().default(''),
});

/** O que o Claude devolve para cada desenho. */
export interface IllustrationOutput {
  appropriate: boolean;
  reason: string;
  subject: string;
  svg: string;
}

/**
 * Lê a resposta em texto: <meta>{json}</meta> seguido do <svg> cru.
 * O SVG não vai dentro de JSON de propósito: numa string JSON, uma aspa sem escape
 * fechava a string e o SVG chegava cortado (medido: 1 em 3 chamadas num desenho).
 */
export function parseIllustrationResponse(text: string): IllustrationOutput {
  try {
    const { meta, svg } = splitMetaAndSvg(text);
    return { ...MetaSchema.parse(meta), svg };
  } catch (err) {
    if (err instanceof ClaudeOutputError) throw new IllustrationError(err.message);
    if (err instanceof z.ZodError) throw new IllustrationError('Bloco <meta> inválido.');
    throw err;
  }
}

/** Recusa do modelo (stop_reason "refusal"): tratamos como desenho sinalizado. */
export interface IllustrationRefusal {
  refused: true;
  reason: string;
}

export type IllustrateFn = (png: Buffer) => Promise<IllustrationOutput | IllustrationRefusal>;

export interface ClaudeIllustratorOptions {
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export const DEFAULT_ILLUSTRATION_MODEL = DEFAULT_CLAUDE_MODEL;
// O script de pré-processamento importa daqui.
export { createAnthropicClient } from '@mosaico/shared';

/**
 * Chama o Claude com o desenho (imagem) e o guia de estilo, e recebe o SVG da
 * ilustração em saída estruturada. Fallback no servidor: se o modelo recusar por
 * excesso de cautela, a API tenta outro modelo na mesma chamada.
 */
export function claudeIllustrate(
  client: Anthropic,
  { model = DEFAULT_ILLUSTRATION_MODEL, effort = 'medium' }: ClaudeIllustratorOptions = {},
): IllustrateFn {
  return async (png) => {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort },
      system: [
        { type: 'text', text: ILLUSTRATION_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } },
      ],
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') },
            },
            { type: 'text', text: ILLUSTRATION_USER_PROMPT },
          ],
        },
      ],
    });
    if (response.stop_reason === 'refusal') {
      return { refused: true, reason: response.stop_details?.category ?? 'recusa do modelo' };
    }
    if (response.stop_reason === 'max_tokens') {
      throw new IllustrationError('Resposta incompleta do modelo (max_tokens).');
    }
    return parseIllustrationResponse(responseText(response.content));
  };
}

/** Mínimos para aceitar uma ilustração (ver finishIllustration). */
const MIN_SHAPES = 4;
const MIN_VISIBLE = 0.06;
/** Pedidos ao modelo quando a ilustração volta inválida ou vazia. */
export const MAX_QUALITY_ATTEMPTS = 2;

/** Erros de API tolerados por desenho antes de registrar a falha. */
export const MAX_API_ATTEMPTS = 3;

/** Lado do PNG da ilustração gravado no bucket. */
export const ILLUSTRATION_PNG_SIZE = 1024;
/** Lado do desenho enviado ao Claude: suficiente para ver o traço, barato em tokens. */
const INPUT_SIZE = 512;
const MAX_SVG_CHARS = 60_000;

export class IllustrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IllustrationError';
  }
}

/**
 * Valida o SVG do Claude com o mesmo filtro dos desenhos da plateia e renderiza um
 * PNG transparente. Recusa ilustração vazia (nada visível).
 */
export function finishIllustration(svg: string): { svg: string; png: Buffer } {
  if (!svg.trim()) throw new IllustrationError('SVG vazio.');
  if (!/<\/svg>\s*$/i.test(svg)) throw new IllustrationError('SVG incompleto (sem </svg>).');
  if (svg.length > MAX_SVG_CHARS) {
    throw new IllustrationError(`SVG grande demais (${svg.length} caracteres).`);
  }
  let clean: string;
  try {
    clean = sanitizeSvg(svg);
  } catch (err) {
    if (err instanceof InvalidSvgError) throw new IllustrationError(err.message);
    throw err;
  }
  if (!/viewBox=/i.test(clean)) throw new IllustrationError('SVG sem viewBox.');
  // Medido em ilustrações reais: as boas ocupam 15% a 56% do quadro com 7+ formas; a
  // resposta "vazia" do modelo trazia só a sombra no chão (2,5%, 1 forma).
  const shapes = (clean.match(/<(path|circle|ellipse|rect|polygon|polyline|line|text)\b/g) ?? [])
    .length;
  if (shapes < MIN_SHAPES || visibleFraction(clean) < MIN_VISIBLE) {
    throw new IllustrationError('Ilustração vazia ou quase vazia.');
  }
  return { svg: clean, png: renderPng(clean, ILLUSTRATION_PNG_SIZE, null) };
}

export interface IllustratorOptions {
  concurrency?: number;
  model?: string;
  now?: () => Date;
  /** Só reprocessa no sweep desenhos sem resultado há mais que isto (outra instância pode estar neles). */
  staleAfterMs?: number;
}

/**
 * Fila em memória: ilustra cada desenho assim que ele chega, com concorrência limitada.
 * O resultado (inclusive falha) vai para ilustracoes/<id>.json; sweep() recupera o que
 * ficou sem resultado (reinício da instância, deploy no meio do evento).
 */
export class Illustrator {
  private readonly queue: string[] = [];
  private readonly inFlight = new Set<string>();
  private readonly queued = new Set<string>();
  /** Tentativas com erro de API por desenho (nesta instância). */
  private readonly apiFailures = new Map<string, number>();
  private running = 0;
  private readonly concurrency: number;
  private readonly now: () => Date;
  private readonly staleAfterMs: number;
  private idleWaiters: (() => void)[] = [];

  constructor(
    private readonly store: DrawingStore,
    private readonly illustrate: IllustrateFn,
    private readonly options: IllustratorOptions = {},
  ) {
    this.concurrency = options.concurrency ?? 8;
    this.now = options.now ?? (() => new Date());
    this.staleAfterMs = options.staleAfterMs ?? 3 * 60_000;
  }

  enqueue(id: string) {
    if (this.queued.has(id) || this.inFlight.has(id)) return;
    this.queued.add(id);
    this.queue.push(id);
    this.pump();
  }

  /** Enfileira desenhos sem ilustração (nem falha registrada) e com mais de staleAfterMs. */
  async sweep(): Promise<number> {
    const [drawings, index] = await Promise.all([
      this.store.list(),
      readIllustrationIndex(this.store),
    ]);
    const cutoff = this.now().getTime() - this.staleAfterMs;
    const missing = drawings.filter(
      (r) => !index.has(r.id) && !r.excluded && Date.parse(r.createdAt) <= cutoff,
    );
    missing.forEach((r) => this.enqueue(r.id));
    if (missing.length) log('INFO', 'ilustrações recuperadas no sweep', { count: missing.length });
    return missing.length;
  }

  get pending() {
    return this.queue.length + this.running;
  }

  /** Resolve quando a fila esvazia (usado em testes e no script de pré-processamento). */
  idle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private pump() {
    while (this.running < this.concurrency && this.queue.length) {
      const id = this.queue.shift()!;
      this.queued.delete(id);
      this.inFlight.add(id);
      this.running++;
      void this.process(id).finally(() => {
        this.running--;
        this.inFlight.delete(id);
        this.pump();
        if (this.pending === 0) {
          const waiters = this.idleWaiters;
          this.idleWaiters = [];
          waiters.forEach((w) => w());
        }
      });
    }
  }

  private async process(id: string) {
    const started = Date.now();
    const model = this.options.model ?? DEFAULT_ILLUSTRATION_MODEL;
    const save = (info: Omit<IllustrationInfo, 'createdAt' | 'model'>) =>
      this.store.saveFile(
        illustrationKey(id, 'json'),
        Buffer.from(JSON.stringify({ ...info, model, createdAt: this.now().toISOString() })),
        'application/json',
      );
    try {
      const input = renderPng(await this.store.readSvg(id), INPUT_SIZE);
      // Ilustração inválida ou vazia: pede de novo antes de desistir (a 2ª quase sempre vem boa).
      let output: Awaited<ReturnType<IllustrateFn>> | undefined;
      let result: { svg: string; png: Buffer } | undefined;
      for (let attempt = 1; ; attempt++) {
        output = await this.illustrate(input);
        if ('refused' in output || !output.appropriate) break;
        try {
          result = finishIllustration(output.svg);
          break;
        } catch (err) {
          if (!(err instanceof IllustrationError) || attempt >= MAX_QUALITY_ATTEMPTS) throw err;
          log('WARNING', 'ilustração rejeitada, pedindo de novo', {
            drawing_id: id,
            error: err.message,
          });
        }
      }
      if ('refused' in output) {
        await save({ status: 'flagged', reason: `recusado pelo modelo: ${output.reason}` });
      } else if (!output.appropriate || !result) {
        await save({ status: 'flagged', subject: output.subject, reason: output.reason });
      } else {
        await this.store.saveFile(
          illustrationKey(id, 'svg'),
          Buffer.from(result.svg),
          'image/svg+xml',
        );
        await this.store.saveFile(illustrationKey(id, 'png'), result.png, 'image/png');
        await save({ status: 'done', subject: output.subject });
      }
      log('INFO', 'desenho ilustrado', { drawing_id: id, ms: Date.now() - started });
    } catch (err) {
      // Erro do próprio desenho (SVG inválido, resposta incompleta) é definitivo. Erro de
      // API (chave, workspace, rate limit, rede) não é culpa do desenho: o sweep tenta de
      // novo, e só depois de MAX_API_ATTEMPTS a falha é registrada. Assim uma chave mal
      // configurada no início do evento não condena todos os desenhos ao rabisco.
      const attempts = (this.apiFailures.get(id) ?? 0) + 1;
      const permanent = err instanceof IllustrationError || attempts >= MAX_API_ATTEMPTS;
      log(permanent ? 'ERROR' : 'WARNING', 'falha ao ilustrar', {
        drawing_id: id,
        attempt: attempts,
        permanent,
        error: String(err),
      });
      if (!permanent) {
        this.apiFailures.set(id, attempts);
        return;
      }
      this.apiFailures.delete(id);
      await save({ status: 'failed', reason: (err as Error).message.slice(0, 300) }).catch(
        () => undefined,
      );
    }
  }
}
