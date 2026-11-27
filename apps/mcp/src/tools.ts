import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod';
import {
  ANONYMOUS_HANDLE,
  composeGrid,
  drawingKey,
  isDrawingId,
  latestPerAuthor,
  log,
  mosaicKey,
  renderPng,
  type DrawingRecord,
  type DrawingStore,
} from '@mosaico/shared';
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
}

const INSTRUCTIONS = `Desenhos feitos pela plateia do FING (Garanhuns) no celular, para montar um mosaico ao vivo no telão.

Fluxo recomendado:
1. list_drawings: quantos desenhos chegaram e de quem (@).
2. get_contact_sheet: modere visualmente em lote, página a página. Cada miniatura tem um número; o texto da resposta mapeia número → drawing_id.
3. exclude_drawing: tire do mosaico tudo que for impróprio para um telão de evento (nudez, violência, símbolos de ódio, ofensas, dados pessoais) e também @ ofensivos. Na dúvida, exclua e diga o motivo.
4. render_mosaic: gera o PNG final do mosaico (grade + @ de cada pessoa) e devolve uma URL temporária. No Canva, use upload_asset_from_url com essa URL e crie o design a partir dela.
   Alternativa: list_drawings com with_urls=true devolve a URL do PNG de cada desenho, para montar a grade dentro do próprio Canva.

Cada pessoa aparece uma vez: se reenviou, vale o último desenho. Desenhos sem @ aparecem como anônimos.`;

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

      const items = await Promise.all(
        drawings.map(async (r) => ({
          drawing_id: r.id,
          handle: displayHandle(r),
          created_at: r.createdAt,
          ...(r.excluded ? { excluded: true, excluded_reason: r.excludedReason } : {}),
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
      const pngs = await Promise.all(slice.map((r) => store.readPng(r.id)));
      const grid = composeGrid(
        slice.map((r, i) => ({
          png: pngs[i]!,
          badge: String(offset + i + 1),
          label: `${displayHandle(r)}${r.excluded ? ' (excl.)' : ''}`,
        })),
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

  return server;
}
