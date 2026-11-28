import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import sharp from 'sharp';
import * as z from 'zod';
import {
  ANONYMOUS_HANDLE,
  composeGrid,
  compositionKey,
  drawingKey,
  LAYOUT_SHAPES,
  isDrawingId,
  latestPerAuthor,
  log,
  mosaicKey,
  renderPng,
  illustrationKey,
  readIllustrationIndex,
  sceneKey,
  type BoldLevel,
  type IllustrationInfo,
  type DrawingRecord,
  type DrawingStore,
} from '@mosaico/shared';
import {
  ComposeError,
  composeMosaic,
  defaultArea,
  DRAWINGS_GROUP_ID,
  layoutFor,
  MAX_ART_SVG_CHARS,
  renderLayoutPreview,
} from './compose.js';
import { DrawingEnhancer } from './enhance.js';
import { MAX_SCENE_ELEMENTS, SceneError, type SceneDirector } from './scene.js';
import { compactForClaude } from './image.js';

export interface McpDeps {
  store: DrawingStore;
  signedUrlTtlSeconds: number;
  now?: () => Date;
  /** Largura da miniatura devolvida por get_drawing. */
  thumbWidth?: number;
  contactSheetPageSize?: number;
  contactSheetCell?: number;
  mosaicMaxWidth?: number;
  mosaicPreviewWidth?: number;
  /** Compartilhado entre requisições (o servidor é stateless) para o cache valer no palco. */
  enhancer?: DrawingEnhancer;
  /** Cena única desenhada pelo Claude; ausente sem chave da API. */
  scene?: SceneDirector;
}

const INSTRUCTIONS = `Desenhos feitos pela plateia do FING (Garanhuns) no celular, para montar um mosaico ao vivo no telão.

Assim que cada desenho chega, o Claude (via API) o redesenha como ilustração vetorial no estilo do evento, isolada e sem fundo. O status aparece em list_drawings e get_contact_sheet: pronta, pendente, falhou ou sinalizada (o ilustrador achou o desenho impróprio).

Fluxo recomendado para o mosaico final: uma ÚNICA ilustração em que os desenhos interagem (create_scene). compose_mosaic e render_mosaic são reservas.

Fluxo recomendado:
1. list_drawings: quantos desenhos chegaram e de quem (@).
2. get_contact_sheet: modere visualmente em lote, página a página. Cada célula mostra a ilustração e, no canto, o rabisco original: julgue os dois. Desenhos "sinalizados" merecem atenção redobrada. O texto da resposta mapeia número → drawing_id.
3. exclude_drawing: tire do mosaico tudo que for impróprio para um telão de evento (nudez, violência, símbolos de ódio, ofensas, dados pessoais) e também @ ofensivos. Na dúvida, exclua e diga o motivo.
4. create_scene: o Claude (via API, no servidor) redesenha os desenhos escolhidos juntos numa só ilustração, com os elementos interagindo (o boneco segura a flor, o gato dorme no telhado…). Escolha até ${MAX_SCENE_ELEMENTS} desenhos com ilustração pronta, variados entre si; sem escolha, o servidor pega uma amostra. Passe um tema se o apresentador sugerir. Leva alguns minutos: chame get_scene em seguida e repita enquanto o status for "running" (cada chamada espera até ~25 s). Quando ficar pronta, conte a história da cena para a plateia (story e interactions) e leve a scene_url ao Canva.
   Reserva: compose_mosaic, abaixo.
5. compose_mosaic: você cria a arte do mosaico como SVG (fundo, título, molduras, decoração) e o servidor encaixa os desenhos.
   - Passe layout (grid, circle ou word, por exemplo os desenhos formando "FING") e deixe um <g id="desenhos"/> vazio onde os desenhos devem entrar; o que vier depois dele no SVG fica por cima.
   - Por padrão entram as ilustrações (isoladas, sem fundo): crie um fundo bonito e deixe as ilustrações respirarem. Quem ainda não tem ilustração entra com o rabisco melhorado (recortado, centralizado e com traço mais grosso: bold 0 a 3) num cartão branco; a resposta diz quantos entraram como ilustração.
   - Antes, preview_layout mostra onde as células caem, sem custo, para você planejar título e arte em volta.
   - Fonte disponível: só "DM Sans" (400 e 700). Sem <style>, sem imagens externas; gradientes e filtros (sombra) são permitidos.
   - Confira a prévia devolvida e ajuste uma vez se precisar; não gaste mais de 2 ou 3 tentativas no palco.
6. No Canva, use upload_asset_from_url com a scene_url (ou a mosaic_url) (um único upload) e crie o design a partir dela. Não monte a grade dentro do Canva desenho por desenho.
Plano de reserva: se compose_mosaic falhar ou o tempo apertar, render_mosaic gera na hora uma grade simples com título.

Cada pessoa aparece uma vez: se reenviou, vale o último desenho. Desenhos sem @ aparecem como anônimos.`;

/** Embrulha um PNG num SVG para reaproveitar renderPng (redimensiona com a fonte certa). */
async function previewSvg(png: Buffer) {
  const { width = 1920, height = 1080 } = await sharp(png).metadata();
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${png.toString('base64')}"/></svg>`;
}

/** Campos de ilustração para as respostas em JSON. */
function illustrationFields(info: IllustrationInfo | undefined) {
  if (!info) return { illustration: 'pendente' };
  const status = { done: 'pronta', flagged: 'sinalizada', failed: 'falhou' }[info.status];
  return {
    illustration: status,
    ...(info.subject ? { subject: info.subject } : {}),
    ...(info.status !== 'done' && info.reason ? { illustration_note: info.reason } : {}),
  };
}

const ttlText = (deps: McpDeps) => `${Math.round(deps.signedUrlTtlSeconds / 60)} min`;

const displayHandle = (r: DrawingRecord) =>
  r.handle === ANONYMOUS_HANDLE ? 'anônimo' : `@${r.handle}`;

const text = (value: unknown): CallToolResult['content'][number] => ({
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
});

const image = async (png: Buffer): Promise<CallToolResult['content'][number]> => ({
  type: 'image',
  data: (await compactForClaude(png)).toString('base64'),
  mimeType: 'image/png',
});

const fail = (message: string): CallToolResult => ({ isError: true, content: [text(message)] });

const areaSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
  })
  .describe(
    'Região do canvas (nas coordenadas do viewBox) onde os desenhos entram. Padrão: o canvas com 5% de margem.',
  );

const layoutFields = {
  shape: z
    .enum(LAYOUT_SHAPES)
    .describe(
      'grid (grade), circle (anéis a partir do centro) ou word (os desenhos formam um texto).',
    ),
  area: areaSchema.optional(),
  word: z
    .string()
    .max(12)
    .optional()
    .describe(
      'Texto formado pelos desenhos quando shape = "word" (ex.: "FING"). Fica melhor com 30+ desenhos.',
    ),
};

/** Desenhos que entram no mosaico: último envio de cada pessoa, sem os excluídos. */
async function approvedDrawings(store: DrawingStore) {
  return latestPerAuthor(await store.list()).filter((r) => !r.excluded);
}

function guarded<A>(name: string, handler: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    const started = Date.now();
    try {
      const result = await handler(args);
      log('INFO', 'tool', { tool: name, ms: Date.now() - started, error: result.isError ?? false });
      return result;
    } catch (err) {
      log('ERROR', 'tool falhou', { tool: name, error: String(err), stack: (err as Error).stack });
      return fail(`Falha em ${name}: ${(err as Error).message}`);
    }
  };
}

export function buildMcpServer(deps: McpDeps): McpServer {
  const {
    store,
    signedUrlTtlSeconds,
    now = () => new Date(),
    thumbWidth = 384,
    contactSheetPageSize = 20,
    contactSheetCell = 180,
    mosaicMaxWidth = 4000,
    mosaicPreviewWidth = 800,
  } = deps;
  const enhancer = deps.enhancer ?? new DrawingEnhancer(store);
  const expiresAt = () => new Date(now().getTime() + signedUrlTtlSeconds * 1000).toISOString();

  const server = new McpServer(
    { name: 'mosaico-ao-vivo', title: 'Mosaico ao Vivo · FING', version: '0.1.0' },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    'list_drawings',
    {
      title: 'Listar desenhos',
      description:
        'Lista os desenhos enviados pela plateia: drawing_id, @ e horário de envio. Por padrão traz só o último envio de cada pessoa e esconde os excluídos.',
      inputSchema: {
        since: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe('Só desenhos enviados a partir deste instante (ISO 8601).'),
        include_excluded: z
          .boolean()
          .optional()
          .describe('Inclui desenhos marcados como excluídos (padrão: false).'),
        all_versions: z
          .boolean()
          .optional()
          .describe('Inclui envios anteriores de quem mandou mais de um desenho (padrão: false).'),
        with_urls: z
          .boolean()
          .optional()
          .describe(
            `Inclui uma URL temporária (${ttlText(deps)}) do PNG de cada desenho, útil para enviar ao Canva (padrão: false).`,
          ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded('list_drawings', async ({ since, include_excluded, all_versions, with_urls }) => {
      const all = await store.list();
      let drawings = all_versions ? [...all] : latestPerAuthor(all);
      if (since) drawings = drawings.filter((r) => Date.parse(r.createdAt) >= Date.parse(since));
      const excludedCount = drawings.filter((r) => r.excluded).length;
      if (!include_excluded) drawings = drawings.filter((r) => !r.excluded);
      drawings.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const illustrations = await readIllustrationIndex(store);

      const items = await Promise.all(
        drawings.map(async (r) => ({
          drawing_id: r.id,
          handle: displayHandle(r),
          created_at: r.createdAt,
          ...(r.excluded ? { excluded: true, excluded_reason: r.excludedReason } : {}),
          ...illustrationFields(illustrations.get(r.id)),
          ...(with_urls
            ? { png_url: await store.signedUrl(drawingKey(r.id, 'png'), signedUrlTtlSeconds) }
            : {}),
        })),
      );
      return {
        content: [
          text({
            total: items.length,
            excluded_hidden: include_excluded ? 0 : excludedCount,
            ...(with_urls ? { urls_expire_at: expiresAt() } : {}),
            drawings: items,
          }),
        ],
      };
    }),
  );

  server.registerTool(
    'get_drawing',
    {
      title: 'Ver desenho',
      description: `Mostra um desenho (miniatura PNG para você ver) e devolve URLs temporárias (${ttlText(deps)}) do SVG e do PNG em alta.`,
      inputSchema: {
        drawing_id: z.string().describe('drawing_id vindo de list_drawings ou get_contact_sheet.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded('get_drawing', async ({ drawing_id }) => {
      const record = isDrawingId(drawing_id) ? await store.get(drawing_id) : null;
      if (!record) return fail(`Desenho não encontrado: ${drawing_id}`);
      const [svg, svgUrl, pngUrl] = await Promise.all([
        store.readSvg(record.id),
        store.signedUrl(drawingKey(record.id, 'svg'), signedUrlTtlSeconds),
        store.signedUrl(drawingKey(record.id, 'png'), signedUrlTtlSeconds),
      ]);
      return {
        content: [
          await image(renderPng(svg, thumbWidth)),
          text({
            drawing_id: record.id,
            handle: displayHandle(record),
            handle_original: record.handleOriginal,
            created_at: record.createdAt,
            excluded: record.excluded,
            ...(record.excluded ? { excluded_reason: record.excludedReason } : {}),
            png_url: pngUrl,
            svg_url: svgUrl,
            urls_expire_at: expiresAt(),
          }),
        ],
      };
    }),
  );

  server.registerTool(
    'exclude_drawing',
    {
      title: 'Excluir desenho do mosaico',
      description:
        'Marca um desenho como excluído do mosaico (o arquivo não é apagado). Use restore=true para desfazer uma exclusão feita por engano.',
      inputSchema: {
        drawing_id: z.string(),
        reason: z.string().max(200).describe('Motivo curto, ex.: "conteúdo ofensivo".'),
        restore: z.boolean().optional().describe('true devolve o desenho ao mosaico.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    guarded('exclude_drawing', async ({ drawing_id, reason, restore }) => {
      if (!isDrawingId(drawing_id)) return fail(`drawing_id inválido: ${drawing_id}`);
      const updated = await store.updateExclusion(
        drawing_id,
        restore
          ? { excluded: false }
          : { excluded: true, excludedReason: reason, excludedAt: now().toISOString() },
      );
      if (!updated) return fail(`Desenho não encontrado: ${drawing_id}`);
      log('INFO', restore ? 'desenho restaurado' : 'desenho excluído', { drawing_id, reason });
      return {
        content: [
          text(
            restore
              ? `${displayHandle(updated)} (${drawing_id}) voltou para o mosaico.`
              : `${displayHandle(updated)} (${drawing_id}) excluído do mosaico. Motivo: ${reason}`,
          ),
        ],
      };
    }),
  );

  server.registerTool(
    'get_contact_sheet',
    {
      title: 'Folha de moderação',
      description: `Uma imagem com até ${contactSheetPageSize} miniaturas numeradas (com o @ de cada pessoa) para moderar vários desenhos de uma vez. O texto mapeia cada número para o drawing_id. Pagine com page.`,
      inputSchema: {
        page: z.number().int().min(1).optional().describe('Página, a partir de 1 (padrão: 1).'),
        include_excluded: z
          .boolean()
          .optional()
          .describe('Inclui os já excluídos (padrão: false).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded('get_contact_sheet', async ({ page = 1, include_excluded }) => {
      const latest = latestPerAuthor(await store.list());
      const drawings = include_excluded ? latest : latest.filter((r) => !r.excluded);
      const totalPages = Math.max(1, Math.ceil(drawings.length / contactSheetPageSize));
      if (drawings.length === 0) return { content: [text('Nenhum desenho para moderar ainda.')] };
      if (page > totalPages) return fail(`Página ${page} não existe (total: ${totalPages}).`);

      const offset = (page - 1) * contactSheetPageSize;
      const slice = drawings.slice(offset, offset + contactSheetPageSize);
      const illustrations = await readIllustrationIndex(store);
      const [pngs, arts] = await Promise.all([
        Promise.all(slice.map((r) => store.readPng(r.id))),
        Promise.all(
          slice.map((r) =>
            illustrations.get(r.id)?.status === 'done'
              ? store.readFile(illustrationKey(r.id, 'png'))
              : null,
          ),
        ),
      ]);
      const grid = composeGrid(
        slice.map((r, i) => {
          const flag = illustrations.get(r.id)?.status === 'flagged' ? ' (sinalizado)' : '';
          return {
            // Com ilustração, a célula mostra a ilustração e o rabisco original no canto:
            // a moderação precisa ver o que a pessoa realmente desenhou.
            png: arts[i] ?? pngs[i]!,
            inset: arts[i] ? pngs[i]! : undefined,
            badge: String(offset + i + 1),
            label: `${displayHandle(r)}${r.excluded ? ' (excl.)' : flag}`,
          };
        }),
        { columns: 5, cellSize: contactSheetCell, background: '#f1eef8' },
      );
      return {
        content: [
          await image(renderPng(grid.svg, grid.width)),
          text({
            page,
            total_pages: totalPages,
            total_drawings: drawings.length,
            items: slice.map((r, i) => ({
              n: offset + i + 1,
              drawing_id: r.id,
              handle: displayHandle(r),
              ...(r.excluded ? { excluded: true } : {}),
              ...illustrationFields(illustrations.get(r.id)),
            })),
          }),
        ],
      };
    }),
  );

  server.registerTool(
    'render_mosaic',
    {
      title: 'Gerar mosaico',
      description: `Gera o PNG final do mosaico com os desenhos aprovados (último de cada pessoa, sem os excluídos), com o @ sob cada um e um título. Grava no bucket e devolve uma URL temporária (${ttlText(deps)}) pronta para o upload_asset_from_url do Canva, mais uma prévia.`,
      inputSchema: {
        title: z
          .string()
          .max(80)
          .optional()
          .describe('Título no topo (padrão: "Mosaico ao Vivo").'),
        subtitle: z
          .string()
          .max(120)
          .optional()
          .describe('Linha abaixo do título (padrão: "FING · Garanhuns").'),
        columns: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe('Colunas da grade (padrão: automático).'),
        drawing_ids: z
          .array(z.string())
          .optional()
          .describe('Usar só estes desenhos, nesta ordem (padrão: todos os aprovados).'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    guarded('render_mosaic', async ({ title, subtitle, columns, drawing_ids }) => {
      let drawings = await approvedDrawings(store);
      if (drawing_ids?.length) {
        const byId = new Map(drawings.map((r) => [r.id, r]));
        drawings = drawing_ids.map((id) => byId.get(id)).filter((r): r is DrawingRecord => !!r);
      }
      if (drawings.length === 0) return fail('Nenhum desenho aprovado para o mosaico.');

      const cols = columns ?? Math.ceil(Math.sqrt(drawings.length));
      // Célula encolhe com muitos desenhos para o PNG não passar de ~mosaicMaxWidth.
      const cellSize = Math.max(120, Math.min(320, Math.floor(mosaicMaxWidth / (cols * 1.12))));
      const pngs = await Promise.all(drawings.map((r) => store.readPng(r.id)));
      const grid = composeGrid(
        drawings.map((r, i) => ({
          png: pngs[i]!,
          label: r.handle === ANONYMOUS_HANDLE ? undefined : `@${r.handle}`,
        })),
        {
          columns: cols,
          cellSize,
          title: title ?? 'Mosaico ao Vivo',
          subtitle: subtitle ?? 'FING · Garanhuns',
        },
      );
      const full = renderPng(grid.svg, grid.width);
      const key = await store.saveFile(mosaicKey(now()), full, 'image/png');
      const url = await store.signedUrl(key, signedUrlTtlSeconds);
      return {
        content: [
          await image(renderPng(grid.svg, Math.min(mosaicPreviewWidth, grid.width))),
          text({
            mosaic_url: url,
            urls_expire_at: expiresAt(),
            object: key,
            drawings: drawings.length,
            width: grid.width,
            height: grid.height,
            bytes: full.length,
          }),
        ],
      };
    }),
  );

  server.registerTool(
    'create_scene',
    {
      title: 'Criar cena única',
      description: `Dispara a cena final: o Claude redesenha até ${MAX_SCENE_ELEMENTS} desenhos (com ilustração pronta e aprovados) juntos numa única ilustração em que eles interagem entre si. Roda em segundo plano por alguns minutos: devolve um scene_id para acompanhar com get_scene.`,
      inputSchema: {
        drawing_ids: z
          .array(z.string())
          .max(MAX_SCENE_ELEMENTS)
          .optional()
          .describe(
            `Desenhos da cena (até ${MAX_SCENE_ELEMENTS}, com ilustração "pronta"). Padrão: amostra variada dos aprovados.`,
          ),
        theme: z
          .string()
          .max(200)
          .optional()
          .describe('Tema ou cenário sugerido, ex.: "um dia de festa em Garanhuns".'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    guarded('create_scene', async ({ drawing_ids, theme }) => {
      if (!deps.scene) {
        return fail(
          'A cena precisa da chave da API do Claude no servidor MCP (ANTHROPIC_API_KEY).',
        );
      }
      try {
        const { status } = await deps.scene.start(
          await approvedDrawings(store),
          drawing_ids,
          theme,
        );
        return {
          content: [
            text({
              scene_id: status.scene_id,
              status: status.status,
              drawings: status.drawings.length,
              elements: status.drawings.map((d) => d.subject),
              next: 'Chame get_scene com este scene_id até o status mudar (leva alguns minutos).',
            }),
          ],
        };
      } catch (err) {
        if (err instanceof SceneError) return fail(err.message);
        throw err;
      }
    }),
  );

  server.registerTool(
    'get_scene',
    {
      title: 'Ver cena',
      description: `Status da cena criada por create_scene. Enquanto "running", espera até ~25 s por novidade antes de responder. Quando "done", mostra a prévia e devolve a scene_url (temporária, ${ttlText(deps)}) para o upload_asset_from_url do Canva, além da história da cena.`,
      inputSchema: {
        scene_id: z.string(),
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(25)
          .optional()
          .describe('Quanto esperar por novidade se ainda estiver em andamento (padrão: 20).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded('get_scene', async ({ scene_id, wait_seconds = 20 }) => {
      if (!deps.scene) return fail('Cena indisponível: falta a chave da API no servidor MCP.');
      const status = await deps.scene.status(scene_id, wait_seconds * 1000);
      if (!status) return fail(`Cena não encontrada: ${scene_id}`);
      if (status.status === 'running') {
        const elapsed = Math.round((now().getTime() - Date.parse(status.started_at)) / 1000);
        return {
          content: [
            text({
              scene_id,
              status: 'running',
              elapsed_seconds: elapsed,
              next: 'Ainda desenhando. Chame get_scene de novo.',
            }),
          ],
        };
      }
      if (status.status === 'failed') {
        return {
          isError: true,
          content: [
            text({
              scene_id,
              status: 'failed',
              error: status.error,
              next: 'Tente create_scene de novo (talvez com menos desenhos) ou use compose_mosaic.',
            }),
          ],
        };
      }
      const png = await store.readFile(sceneKey(scene_id, 'png'));
      if (!png) return fail('A cena terminou, mas o PNG não foi encontrado.');
      const url = await store.signedUrl(sceneKey(scene_id, 'png'), signedUrlTtlSeconds);
      return {
        content: [
          await image(renderPng(await previewSvg(png), 900)),
          text({
            scene_id,
            status: 'done',
            scene_url: url,
            urls_expire_at: expiresAt(),
            title: status.title,
            story: status.story,
            interactions: status.interactions,
            drawings: status.drawings.map((d) => `${d.subject} (@${d.handle})`),
          }),
        ],
      };
    }),
  );

  server.registerTool(
    'preview_layout',
    {
      title: 'Prévia do layout',
      description:
        'Mostra onde as células dos desenhos cairiam no canvas (caixas cinza, sem os desenhos) e devolve a caixa ocupada. Rápido; use para planejar a arte do compose_mosaic.',
      inputSchema: {
        canvas_width: z
          .number()
          .positive()
          .optional()
          .describe('Largura do viewBox (padrão: 1920).'),
        canvas_height: z
          .number()
          .positive()
          .optional()
          .describe('Altura do viewBox (padrão: 1080).'),
        ...layoutFields,
        count: z
          .number()
          .int()
          .min(1)
          .max(2000)
          .optional()
          .describe('Quantos desenhos (padrão: os aprovados agora).'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(
      'preview_layout',
      async ({ canvas_width = 1920, canvas_height = 1080, shape, area, word, count }) => {
        const n = count ?? (await approvedDrawings(store)).length;
        if (n === 0) return fail('Nenhum desenho aprovado ainda; passe count para simular.');
        const canvas = { minX: 0, minY: 0, width: canvas_width, height: canvas_height };
        try {
          const region = area ?? defaultArea(canvas);
          const layout = layoutFor({ shape, area: region, word }, canvas, n);
          return {
            content: [
              await image(renderLayoutPreview(canvas, region, layout.slots)),
              text({ count: n, shape, cell: layout.cell, cells_bbox: layout.bbox, area: region }),
            ],
          };
        } catch (err) {
          if (err instanceof ComposeError) return fail(err.message);
          throw err;
        }
      },
    ),
  );

  server.registerTool(
    'compose_mosaic',
    {
      title: 'Compor mosaico com arte',
      description: `Gera o mosaico final a partir de uma arte SVG escrita por você. O servidor sanitiza o SVG, melhora cada desenho (recorte/centralização e traço mais grosso) e o encaixa: pelo layout, dentro de <g id="${DRAWINGS_GROUP_ID}"/>, e/ou em tags <image href="drawing:<drawing_id>" x y width height/> que você mesmo escrever (para destacar alguns). Só entram desenhos aprovados. Devolve uma prévia e uma URL temporária (${ttlText(deps)}) do PNG para o upload_asset_from_url do Canva.`,
      inputSchema: {
        svg: z
          .string()
          .max(MAX_ART_SVG_CHARS)
          .describe(
            'Arte completa: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 W H">…</svg>. Fonte: font-family="DM Sans" (400/700).',
          ),
        layout: z
          .object({
            ...layoutFields,
            labels: z.boolean().optional().describe('@ sob cada desenho (padrão: true).'),
            label_color: z
              .string()
              .optional()
              .describe('Cor do @, ex.: "#ffffff" (padrão: "#1e1b2e").'),
            tile_radius: z
              .number()
              .min(0)
              .max(0.5)
              .optional()
              .describe(
                'Canto arredondado da célula, em fração do lado (padrão: 0.06; 0.5 = círculo).',
              ),
          })
          .optional()
          .describe(
            'Como o servidor posiciona os desenhos. Sem layout, só entram os <image href="drawing:…"> explícitos.',
          ),
        drawing_ids: z
          .array(z.string())
          .optional()
          .describe(
            'Desenhos do layout, nesta ordem (padrão: todos os aprovados que não foram usados explicitamente).',
          ),
        source: z
          .enum(['illustration', 'drawing'])
          .optional()
          .describe(
            'illustration (padrão): usa a ilustração que o Claude fez de cada desenho, isolada e sem fundo; quem ainda não tem ilustração entra com o rabisco em cartão branco. drawing: sempre o rabisco.',
          ),
        trim: z
          .boolean()
          .optional()
          .describe('Recorta o branco e centraliza cada desenho (padrão: true).'),
        bold: z
          .number()
          .int()
          .min(0)
          .max(3)
          .optional()
          .describe('Traço mais grosso: 0 original, 1 leve (padrão), 2 médio, 3 forte.'),
        output_width: z
          .number()
          .int()
          .min(600)
          .max(5000)
          .optional()
          .describe('Largura do PNG final em px (padrão: a do viewBox, entre 1600 e 4000).'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    guarded(
      'compose_mosaic',
      async ({ svg, layout, drawing_ids, source, trim = true, bold = 1, output_width }) => {
        try {
          const result = await composeMosaic(
            {
              svg,
              layout: layout && {
                shape: layout.shape,
                area: layout.area,
                word: layout.word,
                labels: layout.labels,
                labelColor: layout.label_color,
                tileRadius: layout.tile_radius,
              },
              drawingIds: drawing_ids,
              source,
              trim,
              bold: bold as BoldLevel,
              outputWidth: output_width,
            },
            await approvedDrawings(store),
            enhancer,
          );
          if (result.placed === 0) {
            return fail(
              'Nenhum desenho na arte: passe layout ou use <image href="drawing:<drawing_id>">.',
            );
          }
          const at = now();
          const key = await store.saveFile(compositionKey(at, 'png'), result.png, 'image/png');
          await store.saveFile(
            compositionKey(at, 'svg'),
            Buffer.from(result.sourceSvg),
            'image/svg+xml',
          );
          const url = await store.signedUrl(key, signedUrlTtlSeconds);
          return {
            content: [
              await image(result.preview),
              text({
                mosaic_url: url,
                urls_expire_at: expiresAt(),
                object: key,
                drawings: result.placed,
                illustrated: result.illustrated,
                width: result.width,
                height: result.height,
                bytes: result.png.length,
                ...(result.layout ? { layout: result.layout } : {}),
              }),
            ],
          };
        } catch (err) {
          if (err instanceof ComposeError) return fail(err.message);
          throw err;
        }
      },
    ),
  );

  return server;
}
