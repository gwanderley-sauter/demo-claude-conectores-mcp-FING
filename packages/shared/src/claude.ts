import Anthropic from '@anthropic-ai/sdk';

/** Modelo padrão para tudo que o Claude desenha (ilustrações e cena). */
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';

/**
 * Cliente da API a partir do ambiente. Chave sem workspace fixo (ex.: chave de usuário)
 * exige o cabeçalho anthropic-workspace-id: defina ANTHROPIC_WORKSPACE_ID.
 */
export function createAnthropicClient(env: NodeJS.ProcessEnv = process.env): Anthropic {
  const workspace = env.ANTHROPIC_WORKSPACE_ID?.trim();
  return new Anthropic({
    maxRetries: 4,
    ...(workspace ? { defaultHeaders: { 'anthropic-workspace-id': workspace } } : {}),
  });
}

export class ClaudeOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaudeOutputError';
  }
}

/**
 * Lê uma resposta em texto no formato <meta>{json}</meta> seguido do <svg> cru.
 * O SVG não vai dentro de JSON de propósito: numa string JSON, uma aspa sem escape
 * fechava a string e o SVG chegava cortado (medido: 1 em 3 chamadas num desenho).
 * SVG sem </svg> é devolvido assim mesmo, para a validação recusar e pedir de novo.
 */
export function splitMetaAndSvg(text: string): { meta: unknown; svg: string } {
  const metaRaw = /<meta>\s*([\s\S]*?)\s*<\/meta>/i.exec(text)?.[1];
  if (!metaRaw) throw new ClaudeOutputError('Resposta sem bloco <meta>.');
  let meta: unknown;
  try {
    meta = JSON.parse(metaRaw);
  } catch {
    throw new ClaudeOutputError('Bloco <meta> não é JSON.');
  }
  const start = text.search(/<svg\b/i);
  const end = text.toLowerCase().lastIndexOf('</svg>');
  const svg = start < 0 ? '' : end > start ? text.slice(start, end + 6) : text.slice(start);
  return { meta, svg };
}

/** Texto das respostas do modelo, sem os blocos de pensamento. */
export function responseText(content: { type: string; text?: string }[]): string {
  return content.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join('');
}
