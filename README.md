# Mosaico ao Vivo — demo de Conectores e MCP no FING

Demo ao vivo da palestra sobre conectores e MCP no Claude (FING, Garanhuns). A plateia lê um QR Code, desenha no celular e envia. No palco, o Claude lê os desenhos por um **servidor MCP próprio**, modera, monta um mosaico e o entrega ao **conector oficial do Canva**, tudo na mesma conversa. A demo mostra os dois caminhos de integração lado a lado: um sistema interno exposto via MCP e um conector de mercado.

- RFC original (contexto, objetivos, riscos): [docs/rfc-mosaico-ao-vivo.md](docs/rfc-mosaico-ao-vivo.md)
- Roteiro e checklist do dia: [docs/runbook.md](docs/runbook.md)
- Spike do Canva (pendente): [docs/spike-canva.md](docs/spike-canva.md)
- Infra e deploy: [infra/README.md](infra/README.md)

> **Para quem vai continuar (Luís / Claude do Luís):** comece por [Status e próximos passos](#status-e-próximos-passos). O código está completo e testado localmente; **nada foi criado no GCP ainda** e o spike do Canva não rodou. A seção [Armadilhas conhecidas](#armadilhas-conhecidas) explica decisões que parecem estranhas no código. Não desfaça nenhuma delas sem ler o motivo.

---

## Sumário

1. [Como funciona](#como-funciona)
2. [Estrutura do repositório](#estrutura-do-repositório)
3. [Rodando local](#rodando-local)
4. [Componentes em detalhe](#componentes-em-detalhe)
5. [Infra, deploy e variáveis](#infra-deploy-e-variáveis)
6. [Segurança, privacidade e moderação](#segurança-privacidade-e-moderação)
7. [Decisões tomadas](#decisões-tomadas)
8. [Armadilhas conhecidas](#armadilhas-conhecidas)
9. [Status e próximos passos](#status-e-próximos-passos)
10. [Convenções do projeto](#convenções-do-projeto)

---

## Como funciona

```
 PLATEIA                              GCP (southamerica-east1)                         PALCO
 ───────                              ────────────────────────                         ─────
 celular ──QR──► mosaico-draw ─────────► bucket privado ◄──────── mosaico-mcp ◄──MCP── Claude (claude.ai)
                 (Cloud Run)    grava    desenhos/<id>.svg|png    (Cloud Run)   lê,     │
                 · front Fabric.js       mosaicos/<ts>.png        5 ferramentas  modera  │ conector oficial
                 · POST /api/drawings                             signed URLs 1h         ▼
                 · /telao (QR + contador)                                              Canva ── telão
```

1. **Celular:** a pessoa abre o app pelo QR, informa o @ (opcional), desenha em um canvas quadrado com timer de 2:30 e envia. O front exporta SVG (Fabric.js), compacta e faz `POST /api/drawings`.
2. **API (`mosaico-draw`):** aplica rate limit, limita o tamanho a 2 MB, **sanitiza o SVG**, normaliza o @, renderiza um PNG de 1024 px e grava `.svg` + `.png` no bucket, com metadata.
3. **Telão:** `/telao` mostra o QR e um contador ao vivo (polling de `/api/stats` a cada 2 s).
4. **Claude no palco:** com o conector MCP próprio, lista os desenhos, vê um **contact sheet** (uma imagem com até 20 miniaturas numeradas) para moderar em lote, exclui os impróprios e chama `render_mosaic`. Essa ferramenta monta o PNG final no servidor e devolve uma signed URL.
5. **Canva:** o Claude usa o conector do Canva (`upload_asset_from_url`) com essa URL e faz a arte final. A alternativa (plano A) é montar a grade dentro do próprio Canva com `list_drawings(with_urls=true)`, o que depende do spike.

---

## Estrutura do repositório

```
package.json                npm workspaces + scripts raiz (dev, build, lint, typecheck, test)
tsconfig.base.json          TS strict, NodeNext, ESM; tsconfig.json = project references
vitest.config.ts            alias @mosaico/shared → src (testes não exigem build)
eslint.config.js            flat config (typescript-eslint)

packages/shared/            biblioteca usada pelos dois serviços
  src/handle.ts             normalizeHandle, cleanOriginalHandle
  src/drawing-id.ts         createDrawingId, parseDrawingId, drawingKey, mosaicKey
  src/sanitize.ts           sanitizeSvg (DOMPurify + jsdom)
  src/render.ts             renderPng (resvg, fonte DM Sans embutida)
  src/grid.ts               composeGrid (SVG em grade com PNGs embutidos, título, selos, rótulos)
  src/log.ts                log estruturado JSON (Cloud Logging)
  src/store/                DrawingStore: types, gcs.ts (produção), fs.ts (dev/testes), latest.ts
  fonts/                    DM Sans Regular/Bold (OFL)
  test/

apps/draw/                  serviço mosaico-draw
  src/app.ts                createDrawApp (Hono): rotas, rate limit, stats
  src/rate-limit.ts         token bucket em memória
  src/server.ts             bootstrap (env → store → serve)
  web/                      front (Vite + TS vanilla + Fabric.js 7)
    index.html              3 telas: aviso/@ → desenho → enviado
    telao.html              QR + contador
    src/main.ts             fluxo das telas, timer, envio, clientId
    src/drawing.ts          DrawingBoard: Fabric, pincéis, desfazer, export SVG 1000×1000
    src/svg-compact.ts      remove estilos-padrão do SVG do Fabric antes do upload
  Dockerfile
  test/

apps/mcp/                   serviço mosaico-mcp
  src/tools.ts              buildMcpServer: as 5 ferramentas + instruções do servidor
  src/image.ts              compactForClaude (sharp, paleta de 128 cores, cabe em ~110k chars)
  src/app.ts                Express: POST /mcp/:secret (stateless), 404/405, /healthz, /_dev/files
  src/server.ts             bootstrap
  Dockerfile
  test/

infra/terraform/            bucket, Artifact Registry, Secret Manager, SAs + IAM, Cloud Run, WIF
.github/workflows/          ci.yml (qualidade + terraform validate), deploy.yml (build + deploy via WIF)
scripts/seed.mjs            envia desenhos de exemplo pela API (dev ou smoke test na nuvem)
scripts/samples/            10 SVGs de exemplo (sol, casa, gato…)
docs/                       RFC, runbook do evento, roteiro do spike do Canva
```

---

## Rodando local

Requer Node 22.12+ (o `.nvmrc` aponta 24). Não precisa de nuvem: sem `STORAGE=gcs`, os dois serviços gravam e leem em `.data/`, na raiz do repo (ignorado pelo git).

```bash
npm install
npm run dev              # API do draw :8080, Vite :5173, MCP :8081
node scripts/seed.mjs    # 20 desenhos de exemplo → http://localhost:8080 (aceita URL e quantidade)
```

| O quê          | URL                                                                         |
| -------------- | --------------------------------------------------------------------------- |
| App de desenho | http://localhost:5173 (no celular, na mesma rede: `http://<ip-do-pc>:5173`) |
| Telão          | http://localhost:5173/telao.html (no build de produção: `/telao`)           |
| Servidor MCP   | `http://localhost:8081/mcp/dev` (segredo `dev` fora de produção)            |

**Testar o MCP com um Claude:**

```bash
claude mcp add --transport http mosaico-local http://localhost:8081/mcp/dev   # Claude Code
npx @modelcontextprotocol/inspector                                          # inspeção manual
```

Depois peça ao Claude, por exemplo: _"Liste os desenhos, modere pelo contact sheet e gere o mosaico."_ No dev, as "signed URLs" apontam para `http://localhost:8081/_dev/files/...`.

**Qualidade (rode antes de cada commit; a CI roda o mesmo):**

```bash
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

Hoje: 72 testes em 6 arquivos. Cobrem normalização, ids, 14 vetores de SVG malicioso, render, store, API do draw, compactação do SVG, as ferramentas MCP via cliente em memória e o HTTP do MCP (segredo, 404, 405).

**Rodar o build de produção local** (igual ao container):

```bash
npm run build
PORT=8080 node apps/draw/dist/server.js     # serve também dist/web (front buildado) e /telao
PORT=8081 node apps/mcp/dist/server.js
```

---

## Componentes em detalhe

### App de desenho (`apps/draw/web`)

- **Telas:** (1) aviso _"Seu desenho e seu @ vão aparecer no telão"_ + @ opcional; (2) desenho com timer, desfazer e enviar; (3) confirmação, com a opção "Fazer outro desenho" (vale o último envio).
- **Canvas:** área lógica fixa de **1000×1000**, escalada ao viewport (`setDimensions` + `setZoom`). Todo SVG sai com o mesmo tamanho, qualquer que seja o celular.
- **Pincéis:** lápis, spray, padrão (PatternBrush) e borracha. A borracha é um lápis branco, porque o Fabric 7 não traz borracha no core e o fundo é sempre branco. Há 10 cores e 3 espessuras.
- **Desfazer:** é uma pilha própria, alimentada pelo evento `path:created`. O Fabric não tem desfazer nativo.
- **Timer:** vem de `GET /api/config` (`TIMER_SECONDS`). Ao zerar, o app envia sozinho se houver traço; sem traço, mostra "o tempo acabou".
- **Celular:** viewport travado, `touch-action: none` e `preventDefault` de `touchmove` **só no quadro**, para o resto da página ainda rolar e o botão de envio nunca ficar inalcançável. O layout foi verificado em 320×568 e 390×844.
- **`clientId`:** id aleatório guardado no `localStorage`, enviado no header `x-client-id` e no corpo. Identifica reenvios da mesma pessoa e é a chave do rate limit. Usa `crypto.getRandomValues`, porque `randomUUID` não existe em http na LAN.

### API (`apps/draw/src/app.ts`)

| Método e rota        | Entrada                                                  | Saída                                                                                                   |
| -------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `POST /api/drawings` | header `x-client-id`; JSON `{ svg, handle?, clientId? }` | `201 { id, handle }`. Erros: 400 (JSON/svg ausente), 413 (> 2 MB), 422 (SVG inválido), 429 (rate limit) |
| `GET /api/stats`     | —                                                        | `{ drawings, participants, updatedAt }` (cache de 2 s)                                                  |
| `GET /api/config`    | —                                                        | `{ timerSeconds }`                                                                                      |
| `GET /healthz`       | —                                                        | `ok` (startup probe do Cloud Run)                                                                       |
| `GET /telao`, `/*`   | —                                                        | front estático (`dist/web`), só se existir                                                              |

A ordem no `POST` é: rate limit (IP e aparelho) → limite de corpo → validação → `sanitizeSvg` → `renderPng(1024)` → `normalizeHandle` → `createDrawingId` → `store.save`.

### Armazenamento (bucket ou `.data/`)

```
desenhos/<handle>_<YYYYMMDDTHHmmssSSSZ>-<rand4>.svg   ← fonte da verdade da metadata
desenhos/<handle>_<YYYYMMDDTHHmmssSSSZ>-<rand4>.png   ← PNG 1024 px (cópia da metadata)
mosaicos/mosaico_<YYYYMMDDTHHmmssSSSZ>.png            ← gerado por render_mosaic
```

- **Id do desenho (`drawing_id`):** é o nome sem prefixo nem extensão, por exemplo `maria.silva_20261127T153012345Z-a1b2`. É validado por regex em todo lugar, o que também impede path traversal no store em disco.
- **Metadata customizada do GCS:** `handle`, `handle_original`, `client_id`, `created_at`, `excluded`, `excluded_reason` e `excluded_at`. No dev fica em `desenhos/<id>.json`.
- **Uma pessoa, um desenho:** `latestPerAuthor` mantém só o último envio por **aparelho** (`client_id`). Sem aparelho, agrupa pelo @. Anônimos sem aparelho nunca se agrupam. Se o último envio foi excluído, a pessoa fica de fora.

### Servidor MCP (`apps/mcp`)

- **Endpoint:** `POST /mcp/<segredo>`, Streamable HTTP **stateless** (um `McpServer` e um transporte por requisição, resposta JSON). O segredo é comparado em tempo constante; segredo errado ou ausente → 404. `GET`/`DELETE` → 405.
- **Instruções do servidor:** enviadas no `initialize`, explicam ao Claude o fluxo recomendado (listar → contact sheet → excluir → `render_mosaic` → Canva) e o critério de moderação.

| Ferramenta          | Entrada                                                            | Saída                                                                                    |
| ------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `list_drawings`     | `since?` (ISO), `include_excluded?`, `all_versions?`, `with_urls?` | JSON: `total`, `excluded_hidden`, `drawings[{drawing_id, handle, created_at, png_url?}]` |
| `get_drawing`       | `drawing_id`                                                       | imagem (miniatura de 384 px) + JSON com signed URLs (1 h) do SVG e do PNG                |
| `get_contact_sheet` | `page?`, `include_excluded?`                                       | imagem com até 20 miniaturas numeradas e @ + JSON mapeando `n → drawing_id`              |
| `exclude_drawing`   | `drawing_id`, `reason`, `restore?`                                 | texto. Marca `excluded` na metadata; `restore=true` desfaz. Nunca apaga arquivo          |
| `render_mosaic`     | `title?`, `subtitle?`, `columns?`, `drawing_ids?`                  | prévia (imagem) + JSON: `mosaic_url` (signed URL), objeto, dimensões, bytes              |

- **`render_mosaic`:** usa os aprovados (último de cada pessoa, sem excluídos), com colunas = ⌈√n⌉ e célula entre 120 e 320 px, para a largura não passar de ~4000 px. O título padrão é "Mosaico ao Vivo" e o subtítulo, "FING · Garanhuns". Com 120 desenhos, levou ~4,7 s localmente.
- **Imagens para o Claude:** toda imagem devolvida passa por `compactForClaude` (ver [Armadilhas](#armadilhas-conhecidas)).

---

## Infra, deploy e variáveis

Passo a passo completo em [infra/README.md](infra/README.md). Resumo:

- **Terraform:** cria o bucket privado (ciclo de vida de `retention_days`, padrão 7), o Artifact Registry `mosaico`, o secret `mosaico-mcp-path-secret` (gerado pelo Terraform), as SAs `mosaico-draw`, `mosaico-mcp` e `mosaico-deployer`, os Cloud Run `mosaico-draw` e `mosaico-mcp` (imagem placeholder; o pipeline é dono da imagem) e o WIF para o GitHub.
- **IAM mínimo:**
  - `draw`: só cria e lê objetos.
  - `mcp`: lê, lista e atualiza metadata via role customizada; cria objetos **só em `mosaicos/`** (IAM condition); tem `serviceAccountTokenCreator` em si mesma, necessário para assinar as signed URLs v4 via `signBlob` sem chave JSON.
- **CI (`ci.yml`):** lint, format, typecheck, testes, build, `terraform fmt -check` e `validate`.
- **Deploy (`deploy.yml`):** push na `main` ou disparo manual. O `paths-filter` decide quais apps mudaram; autentica via WIF, faz `docker build -f apps/<app>/Dockerfile .` (contexto = raiz), push e `deploy-cloudrun`. Lê as variáveis do repositório `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_WIF_PROVIDER` e `GCP_DEPLOY_SA`. Enquanto `GCP_WIF_PROVIDER` não existir (antes do `terraform apply`), o deploy é pulado, sem falhar.
- **Dockerfiles:** multi-stage com `node:24-slim`. O build compila tudo e o runtime instala só `--omit=dev` do workspace e copia `dist/` + as fontes. Roda como usuário `node`.

| Serviço | Variável                 | Padrão / observação                                          |
| ------- | ------------------------ | ------------------------------------------------------------ |
| ambos   | `STORAGE`                | qualquer valor ≠ `gcs` usa disco local                       |
| ambos   | `BUCKET`                 | obrigatória com `STORAGE=gcs`                                |
| ambos   | `DATA_DIR`               | `.data/` na raiz do repo                                     |
| ambos   | `PORT`                   | 8080 (draw) / 8081 (mcp); o Cloud Run injeta 8080            |
| draw    | `TIMER_SECONDS`          | 150                                                          |
| draw    | `WEB_ROOT`               | `dist/web` se existir                                        |
| mcp     | `MCP_PATH_SECRET`        | `dev` no local; com `gcs`, obrigatória e com ≥ 16 caracteres |
| mcp     | `SIGNED_URL_TTL_SECONDS` | 3600                                                         |
| mcp     | `PUBLIC_URL`             | `http://localhost:8081` (só para as URLs do dev)             |

---

## Segurança, privacidade e moderação

- **SVG é vetor de ataque:** `sanitizeSvg` usa o perfil SVG do DOMPurify e proíbe `script`, `foreignObject`, `style`, `use`, `a` e animações, além de handlers `on*` e **qualquer URL externa** (atributos e `url()` em estilos). Só passam referências `#id` e imagens raster em `data:` (que o pincel "Padrão" usa). A saída é XML re-serializado. O Canva recebe o PNG derivado, nunca o SVG.
- **Bucket:** privado, com _public access prevention_. Acesso externo só por signed URL de 1 h.
- **MCP:** a URL com segredo funciona como credencial (o claude.ai aceita conector sem auth ou com OAuth; header fixo está em beta). Troque o segredo depois do evento (`terraform apply -replace=random_password.mcp_path_secret`).
- **Abuso:** rate limit por aparelho (rajada de 3, depois 1 a cada 20 s) mais um limite **folgado** por IP (300, repondo 5/s), porque no Wi-Fi do evento a plateia inteira pode sair pelo mesmo IP. Os limites são por instância, em memória.
- **Privacidade (LGPD):** aviso na primeira tela, @ opcional e exclusão automática pelo ciclo de vida do bucket. O telão mostra **só a contagem**, nunca os @, que ainda não passaram por moderação.
- **Moderação:** feita pelo Claude no palco via `get_contact_sheet` + `exclude_drawing`, cobrindo o desenho **e** o @. As instruções do servidor MCP pedem para excluir na dúvida.

---

## Decisões tomadas

| Tema               | Decisão                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Stack              | TypeScript ponta a ponta, monorepo npm workspaces, Node 24 (LTS)                              |
| Serviços           | 2 Cloud Run: `draw` (front + API + telão, mesma origem, sem CORS) e `mcp`                     |
| Pipeline           | GitHub Actions + Workload Identity Federation (sem chave JSON)                                |
| Reenvio            | Cada envio vira objeto novo; o mosaico usa o último de cada pessoa (por aparelho)             |
| Auth do MCP        | Conector sem auth do claude.ai, com segredo aleatório no path (Secret Manager)                |
| Ferramentas extras | `get_contact_sheet` (moderação em lote) e `render_mosaic` (plano B do Canva, um único upload) |
| Mosaico            | Plano B por padrão (`render_mosaic` + Canva para a arte final). O plano A depende do spike    |
| Região             | `southamerica-east1`                                                                          |

---

## Armadilhas conhecidas

Cada item abaixo custou uma investigação. Se for mexer nesses pontos, leia antes.

1. **Limite de ~150 mil caracteres por resultado de ferramenta no claude.ai.** Um contact sheet de 20 desenhos em PNG RGBA dava ~167k caracteres em base64. `compactForClaude` (sharp, PNG com paleta de 128 cores) reduz para ~62k sem perda visível e, se ainda passar de 110k, encolhe a imagem. Não devolva PNG cru do resvg ao Claude.
2. **Canva:** `upload_asset_from_url` tem **limite de 30 por minuto** e não existe operação de grade. Com 100 pessoas, o plano A levaria mais de 3 min de upload no palco. Por isso existe o `render_mosaic`.
3. **PatternBrush do Fabric em traço reto ou toque único:** o `<pattern>` sai com `Infinity` no SVG (divisão por zero na bounding box) e o traço some no PNG. Em `drawing.ts`, esse caso vira cor sólida.
4. **Spray gera ~400 bytes por ponto** por causa dos estilos verbosos do Fabric. `svg-compact.ts` remove declarações que já são o padrão do SVG e arredonda números (~40% do tamanho original). A regex **não usa lookbehind** de propósito: Safari antigo no iOS não suporta, e a página inteira quebraria.
5. **Rate limit só por IP bloquearia a plateia** atrás do NAT do Wi-Fi. A chave principal é o aparelho (`x-client-id`).
6. **Deduplicar pelo @ juntaria todos os anônimos** em um só. Por isso a deduplicação é por aparelho.
7. **TypeScript 6, não 7:** o `typescript-eslint` ainda exige `<6.1`. No TS 6, `types` padrão é `[]`, por isso há `"types": ["node"]` no `tsconfig.base.json`.
8. **`fabric` é devDependency do `draw`:** só entra no bundle do Vite. Como dependência normal, puxaria `canvas` e `jsdom` (nativos) para a imagem de produção.
9. **Dev no Windows:** `tsx watch` dentro de `concurrently` aninhado não subia a API, sem nenhum erro. Por isso os scripts de dev usam `node --watch --import tsx` e o `npm run dev` da raiz chama os três processos num único `concurrently`.
10. **Signed URL no Cloud Run sem chave JSON** precisa da SA com `iam.serviceAccountTokenCreator` em si mesma e da API `iamcredentials` ativa. As duas coisas já estão no Terraform.
11. **Testes importam `@mosaico/shared` do código-fonte** (alias no `vitest.config.ts`). Já os apps em runtime e no `tsc -b` usam `packages/shared/dist`, então rode `npm run build -w @mosaico/shared` (o `npm run dev` já faz isso) depois de mudar o shared.

---

## Status e próximos passos

### Feito

- [x] Monorepo, `shared`, API e front do `draw`, telão, servidor MCP com 5 ferramentas, Dockerfiles, Terraform, CI/CD, runbook e roteiro do spike.
- [x] Testes (72) e qualidade passando: lint, format, typecheck e build.
- [x] Fluxo completo validado localmente: desenho no navegador com viewport mobile (lápis, spray, padrão, borracha, desfazer), seed de 22 desenhos, chamadas MCP via HTTP, contact sheet com ~62k caracteres e mosaico de 120 desenhos.
- [x] Runtime das imagens simulado com `npm ci --omit=dev` (os dois apps sobem e respondem).
- [x] `terraform fmt` e `validate` (sem `apply`).

### Pendente, na ordem sugerida

1. **Spike do Canva (decide plano A ou B)** — [docs/spike-canva.md](docs/spike-canva.md).
   - Precisa: conta do Canva autenticada no Claude (no Claude Code, `/mcp` → claude.ai Canva) e 10 PNGs em URLs públicas. O ideal é signed URL do GCS, para validar que o Canva aceita.
   - Amostras: `scripts/samples/*.svg` (rode `npm run dev` + `node scripts/seed.mjs` e use `.data/desenhos/*.png`).
   - Saída: preencher a tabela do doc. Se o plano A vencer, ajustar o texto `INSTRUCTIONS` em `apps/mcp/src/tools.ts`.
2. **Liberar o projeto GCP da Sauter** (questão em aberto do RFC). O `gcloud` da máquina do Gustavo aponta para `lab-demo-plexyai`, mas isso **não está confirmado** como projeto da demo. Não crie recursos sem confirmar.
3. **Provisionar** conforme [infra/README.md](infra/README.md): bucket do state → `terraform apply` → variáveis do GitHub (`gh variable set …`).
4. **Testar o build das imagens** (não foi testado: o Docker Desktop estava parado): `docker build -f apps/draw/Dockerfile .` e `docker build -f apps/mcp/Dockerfile .`.
5. **Primeiro deploy** (Actions → Deploy → Run workflow) e smoke test: `node scripts/seed.mjs <draw_url> 3`, depois excluir os três pelo MCP.
6. **Conectar o MCP no claude.ai** com `terraform output -raw mcp_connector_url` (em Team/Enterprise, só o **Owner** adiciona). Ligar o Canva na mesma conta e testar o roteiro de prompts do [runbook](docs/runbook.md).
7. **Preparação do evento** (checklist no runbook): teste de carga (~200 envios em 2 min), ~20 desenhos de colegas, vídeo de backup, ensaio com celulares reais na rede do local, `min_instances=1` no dia.

### Melhorias opcionais (não bloqueiam)

- Suíte Playwright versionada (iPhone/Pixel). Hoje a validação mobile foi manual.
- Fazer o `deploy.yml` esperar a CI passar (hoje são workflows independentes).
- Cadastrar a página `/telao` com `?url=<link curto>` se houver encurtador ou domínio próprio.

### Questões em aberto (do RFC)

- Data e duração do slot, e quanto tempo cabe à demo (define `TIMER_SECONDS`).
- Público esperado (define o teste de carga e `max_instances`).
- Projeto GCP e domínio da Sauter liberados? O QR pode usar a URL `run.app`.
- O @ é de qual rede? Hoje é livre e normalizado para `[a-z0-9._]`; hífens do LinkedIn são removidos.
- Qual conta do Canva e qual plano do Claude serão usados no palco?

---

## Convenções do projeto

- Código e identificadores em inglês; comentários, mensagens de UI, logs, docs e descrições das ferramentas MCP em **pt-BR**.
- Commits no padrão Conventional Commits (`feat(mcp): …`, `fix(draw): …`, `docs: …`).
- Antes de commitar: `npm run lint && npm run format:check && npm run typecheck && npm test && npm run build`.
- Nada de recurso criado no GCP sem confirmação explícita de quem é dono do projeto.
