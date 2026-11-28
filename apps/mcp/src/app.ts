import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type RequestHandler } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { log } from '@mosaico/shared';
import { DrawingEnhancer } from './enhance.js';
import type { FileUrlSigner } from './file-urls.js';
import { buildMcpServer, type McpDeps } from './tools.js';

export interface McpAppOptions extends McpDeps {
  /** Segredo no path: o conector do claude.ai aponta para /mcp/<secret>. */
  secret: string;
  /** No dev com store em disco, serve os arquivos que as "signed URLs" locais apontam. */
  devFilesDir?: string;
  /** Links de arquivo assinados pelo próprio MCP (quando o GCS não pode assinar). */
  fileSigner?: FileUrlSigner;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

export function createMcpApp(options: McpAppOptions) {
  const { secret, devFilesDir, fileSigner, ...rest } = options;
  // Um enhancer por processo: o cache sobrevive entre as requisições stateless.
  const deps: McpDeps = { ...rest, enhancer: rest.enhancer ?? new DrawingEnhancer(rest.store) };
  const expected = digest(secret);

  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (_req, res) => {
    res.send('ok');
  });

  if (devFilesDir) app.use('/_dev/files', express.static(devFilesDir));

  // GET /files/<chave>?exp=…&sig=… — link temporário para o Canva baixar o PNG.
  if (fileSigner) {
    app.get(/^\/files\/(.+)$/, async (req, res) => {
      const key = String((req.params as Record<string, string>)[0] ?? '');
      const { exp, sig } = req.query as Record<string, string | undefined>;
      if (!fileSigner.verify(key, exp, sig)) {
        res.status(404).send('Not found');
        return;
      }
      const data = await rest.store.readFile(key);
      if (!data) {
        res.status(404).send('Not found');
        return;
      }
      res
        .type(key.endsWith('.svg') ? 'image/svg+xml' : 'image/png')
        .set({
          'Cache-Control': 'private, max-age=300',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        })
        .send(data);
    });
  }

  // Segredo errado responde 404, como se a rota não existisse.
  const checkSecret: RequestHandler = (req, res, next) => {
    const given = digest(String(req.params.secret ?? ''));
    if (!timingSafeEqual(given, expected)) {
      res.status(404).send('Not found');
      return;
    }
    next();
  };

  // Stateless: um servidor + transporte por requisição, nada guardado entre chamadas.
  app.post('/mcp/:secret', checkSecret, express.json({ limit: '1mb' }), async (req, res) => {
    const server = buildMcpServer(deps);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      log('ERROR', 'falha no request MCP', { error: String(err) });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  });

  app.all('/mcp/:secret', checkSecret, (_req, res) => {
    res
      .status(405)
      .set('Allow', 'POST')
      .json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed.' },
        id: null,
      });
  });

  app.use((_req, res) => {
    res.status(404).send('Not found');
  });

  return app;
}
