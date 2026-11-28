# Mosaico ao Vivo — demo de Conectores e MCP no FING

Demo ao vivo da palestra sobre conectores e MCP no Claude (FING, Garanhuns). A plateia lê um QR Code, desenha no celular e envia. No palco, o Claude lê os desenhos por um **servidor MCP próprio**, modera, monta um mosaico e o entrega ao **conector oficial do Canva**, tudo na mesma conversa. A demo mostra os dois caminhos de integração lado a lado: um sistema interno exposto via MCP e um conector de mercado.

- RFC original (contexto, objetivos, riscos): [docs/rfc-mosaico-ao-vivo.md](docs/rfc-mosaico-ao-vivo.md)
- Roteiro e checklist do dia: [docs/runbook.md](docs/runbook.md)
- Spike do Canva (pendente): [docs/spike-canva.md](docs/spike-canva.md)
- Infra e deploy: [infra/README.md](infra/README.md)

> **Para quem vai continuar (Luís / Claude do Luís):** comece por [Status e próximos passos](#status-e-próximos-passos). O código está completo e testado localmente; **nada foi criado no GCP ainda** (projeto definido: `sauter-poc-genai`). O mosaico segue o plano B; falta só validar o upload no Canva. A seção [Armadilhas conhecidas](#armadilhas-conhecidas) explica decisões que parecem estranhas no código. Não desfaça nenhuma delas sem ler o motivo.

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
                 · front Fabric.js       mosaicos/<ts>.png        7 ferramentas  modera  │ conector oficial
                 · POST /api/drawings                             signed URLs 1h         ▼
                 · /telao (QR + contador)                                              Canva ── telão
```

1. **Celular:** a pessoa abre o app pelo QR, informa o @ (opcional), desenha em um canvas quadrado com timer de 2:30 e envia. O front exporta SVG (Fabric.js), compacta e faz `POST /api/drawings`.
2. **API (`mosaico-draw`):** aplica rate limit, limita o tamanho a 2 MB, **sanitiza o SVG**, normaliza o @, renderiza um PNG de 1024 px e grava `.svg` + `.png` no bucket, com metadata.
3. **Telão:** `/telao` mostra o QR e um contador ao vivo (polling de `/api/stats` a cada 2 s).
4. **Claude no palco:** com o conector MCP próprio, lista os desenhos, vê um **contact sheet** (uma imagem com até 20 miniaturas numeradas) para moderar em lote, exclui os impróprios e chama `compose_mosaic`: o Claude escreve a **arte** do mosaico em SVG (fundo, título, molduras) e o servidor encaixa os desenhos aprovados num layout (grade, círculo ou a palavra "FING"), já **melhorados** (recortados, centralizados e com traço mais grosso). A ferramenta devolve uma prévia e a signed URL do PNG final. `render_mosaic` (grade simples) fica como reserva.
5. **Canva:** o Claude usa o conector do Canva (`upload_asset_from_url`) com essa URL e faz a arte final (plano B, decidido). O `list_drawings(with_urls=true)` continua existindo, mas montar a grade dentro do Canva (plano A) foi descartado.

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
  src/layout.ts             computeLayout: posições dos desenhos (grid, circle, word)
  src/enhance.ts            boldenSvg: traço mais grosso no vetor (stroke-width e pontos de spray)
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
  src/tools.ts              buildMcpServer: as 7 ferramentas + instruções do servidor
  src/compose.ts            composeMosaic: arte do Claude + desenhos posicionados; prévia do layout
  src/enhance.ts            DrawingEnhancer: recorte/centralização + bold, com cache em memória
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
ANTHROPIC_API_KEY=... node scripts/illustrate.mjs   # opcional: o Claude ilustra os desenhos que faltam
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

Hoje: 98 testes em 8 arquivos. Cobrem normalização, ids, 14 vetores de SVG malicioso, render, store, API do draw, compactação do SVG, layouts, melhoramento dos desenhos, as ferramentas MCP via cliente em memória (inclusive a composição com arte maliciosa e desenho excluído) e o HTTP do MCP (segredo, 404, 405).

Com pouca memória livre, os workers paralelos do Vitest podem morrer por falta de memória; rode `npx vitest run --no-file-parallelism`.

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
mosaicos/composicao_<YYYYMMDDTHHmmssSSSZ>.png|svg      ← compose_mosaic (PNG final + SVG-fonte da arte)
```

- **Id do desenho (`drawing_id`):** é o nome sem prefixo nem extensão, por exemplo `maria.silva_20261127T153012345Z-a1b2`. É validado por regex em todo lugar, o que também impede path traversal no store em disco.
- **Metadata customizada do GCS:** `handle`, `handle_original`, `client_id`, `created_at`, `excluded`, `excluded_reason` e `excluded_at`. No dev fica em `desenhos/<id>.json`.
- **Uma pessoa, um desenho:** `latestPerAuthor` mantém só o último envio por **aparelho** (`client_id`). Sem aparelho, agrupa pelo @. Anônimos sem aparelho nunca se agrupam. Se o último envio foi excluído, a pessoa fica de fora.

### Ilustração pelo Claude (`apps/draw/src/illustrator.ts`)

Regra da demo: **a única IA é o Claude**. Ele não gera pixels, então cada rabisco é _redesenhado_ como SVG pelo Claude e o servidor converte em PNG.

- **Quando:** assim que o `POST /api/drawings` grava o desenho, o `Illustrator` (fila em memória, `ILLUSTRATION_CONCURRENCY` em paralelo, padrão 8) manda ao Claude o PNG de 512 px do rabisco e o guia de estilo (`illustration-prompt.ts`). No palco tudo já está pronto.
- **Chamada:** `client.beta.messages.create` com `claude-opus-5-5` (`ILLUSTRATION_MODEL`), `effort: "medium"` (`ILLUSTRATION_EFFORT`) e pensamento adaptativo. A resposta é texto: `<meta>{json}</meta>` (`appropriate`, `reason`, `subject`) seguido do `<svg>` cru. O fallback do servidor (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`) refaz a chamada noutro modelo se houver recusa por excesso de cautela.
- **Estilo:** flat vetorial na paleta Sauter, contorno #1E1B2E, **fundo transparente** (ilustração isolada), fiel ao que a pessoa desenhou. Para mudar o visual, edite `ILLUSTRATION_SYSTEM_PROMPT` e reilustre (apague `ilustracoes/` e rode o sweep).
- **Validação:** o SVG passa pelo mesmo `sanitizeSvg` dos desenhos e precisa de `viewBox`, terminar em `</svg>`, ter até 60 mil caracteres, pelo menos 4 formas e 6% do quadro visível. Se não passar, o Claude é chamado de novo uma vez; na segunda falha, o mosaico usa o rabisco. Vira `ilustracoes/<id>.svg` + `.png` (1024 px, transparente).
- **Medido** (16 desenhos, 6 em paralelo, Opus 5.5, effort medium): 62 s no total, de 6 a 39 s por desenho, 16 de 16 na primeira tentativa.
- **Resultado em `ilustracoes/<id>.json`:** `done` (com `subject`), `flagged` (o Claude achou impróprio ou recusou; não há ilustração) ou `failed` (erro de API ou SVG inválido; o mosaico usa o rabisco).
- **Sweep:** na subida e a cada minuto, enfileira desenhos sem `.json` com mais de 3 min (reinício ou deploy no meio do evento). `scripts/illustrate.mjs` faz o mesmo de uma vez, sem esperar os 3 min.
- **Desligado** sem `ANTHROPIC_API_KEY` ou com `ILLUSTRATION=off`. Aí tudo funciona como antes, com os rabiscos melhorados.

### Cena única pelo Claude (`apps/mcp/src/scene.ts`)

O mosaico final é **uma única ilustração** em que os desenhos interagem (o boneco segura a flor, o gato dorme no telhado), e não uma grade de itens soltos.

- **`create_scene`** (até 30 desenhos aprovados com ilustração pronta, mais um tema opcional): grava `mosaicos/cenas/<id>.json` como `running` e devolve o `scene_id` na hora. Em segundo plano, o Claude (`SCENE_MODEL`, padrão `claude-opus-5-5`, `SCENE_EFFORT` padrão `high`, streaming, até 64k tokens) recebe uma folha com as ilustrações numeradas e o SVG de referência de cada uma (até 8 mil caracteres), e redesenha tudo junto numa cena 1920×1000 (`scene-prompt.ts`).
- **Resposta:** `<meta>{title, story, interactions}</meta>` + `<svg>` cru. Validação: sanitização (filtros liberados), `</svg>` no fim, até 150 mil caracteres, 20+ formas e 60%+ do quadro pintado. Uma nova tentativa se falhar.
- **Resultado:** `mosaicos/cenas/<id>.svg` e `.png`. O PNG ganha uma faixa de créditos com os @ de quem está na cena.
- **`get_scene`:** lê o status do bucket (funciona em qualquer instância) e espera até 25 s por novidade. Quando `done`, devolve prévia, `scene_url` (signed URL para o Canva), `story` e `interactions` para o Claude contar a cena à plateia. `running` há mais de 15 min vira `failed` (instância reiniciada).
- **Desligado** sem `ANTHROPIC_API_KEY` no MCP ou com `SCENE=off`: as ferramentas respondem com erro explicando, e `compose_mosaic` / `render_mosaic` continuam como reserva.
- **Ainda não testado com a API real** (teste interrompido para não gerar custo): o tempo por cena (estimado em alguns minutos) e a qualidade das interações precisam ser medidos antes do evento.

### Servidor MCP (`apps/mcp`)

- **Endpoint:** `POST /mcp/<segredo>`, Streamable HTTP **stateless** (um `McpServer` e um transporte por requisição, resposta JSON). O segredo é comparado em tempo constante; segredo errado ou ausente → 404. `GET`/`DELETE` → 405.
- **Instruções do servidor:** enviadas no `initialize`, explicam ao Claude o fluxo recomendado (listar → contact sheet → excluir → `preview_layout` → `compose_mosaic` → Canva, com `render_mosaic` de reserva) e o critério de moderação.

| Ferramenta          | Entrada                                                                | Saída                                                                                    |
| ------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `list_drawings`     | `since?` (ISO), `include_excluded?`, `all_versions?`, `with_urls?`     | JSON: `total`, `excluded_hidden`, `drawings[{drawing_id, handle, created_at, png_url?}]` |
| `get_drawing`       | `drawing_id`                                                           | imagem (miniatura de 384 px) + JSON com signed URLs (1 h) do SVG e do PNG                |
| `get_contact_sheet` | `page?`, `include_excluded?`                                           | imagem com até 20 miniaturas numeradas e @ + JSON mapeando `n → drawing_id`              |
| `exclude_drawing`   | `drawing_id`, `reason`, `restore?`                                     | texto. Marca `excluded` na metadata; `restore=true` desfaz. Nunca apaga arquivo          |
| `render_mosaic`     | `title?`, `subtitle?`, `columns?`, `drawing_ids?`                      | prévia (imagem) + JSON: `mosaic_url` (signed URL), objeto, dimensões, bytes              |
| `preview_layout`    | `shape`, `area?`, `word?`, `canvas_width?`, `canvas_height?`, `count?` | imagem com as células em cinza + JSON: `cell`, `cells_bbox` (para planejar a arte)       |
| `compose_mosaic`    | `svg`, `layout?`, `drawing_ids?`, `trim?`, `bold?`, `output_width?`    | prévia (imagem) + JSON: `mosaic_url` (signed URL), objeto, dimensões, layout             |

- **`render_mosaic`:** usa os aprovados (último de cada pessoa, sem excluídos), com colunas = ⌈√n⌉ e célula entre 120 e 320 px, para a largura não passar de ~4000 px. O título padrão é "Mosaico ao Vivo" e o subtítulo, "FING · Garanhuns". Com 120 desenhos, levou ~4,7 s localmente.
- **`compose_mosaic`** (fluxo principal):
  - O Claude escreve a arte em SVG com `viewBox` e deixa um `<g id="desenhos"/>` vazio. O servidor calcula o `layout` (`grid`, `circle` ou `word`) e coloca ali os desenhos aprovados, com canto arredondado e o @ embaixo (`labels`). O que vem depois do grupo no SVG fica por cima dos desenhos.
  - Para destacar desenhos, o Claude pode escrever `<image href="drawing:<id>" …/>` (até 50). Só passam desenhos **aprovados**: excluídos e versões antigas são recusados.
  - A arte passa pelo mesmo `sanitizeSvg` dos desenhos, com filtros (sombra, desfoque) liberados. Os desenhos são inseridos **depois** da sanitização, e tudo que o servidor insere é escapado. Fonte: só DM Sans.
  - **Melhoramento:** `trim` recorta o branco (sharp) e centraliza num quadrado com 8% de margem (lado mínimo de 30%, para um rabisco não virar pixel gigante). `bold` (0 a 3, padrão 1) multiplica `stroke-width` no vetor por 1,6, 2,2 ou 3 e engrossa pontos de spray com contorno da própria cor.
  - **Tempo medido** (40 desenhos, "FING", 1920×1080): 7,7 s na primeira chamada; 1,2 s nas seguintes, porque o `DrawingEnhancer` guarda os desenhos melhorados em memória por processo. Com `min_instances=1` no dia, vale fazer uma composição de aquecimento antes de subir ao palco.
  - `word` fica legível a partir de ~40 desenhos ("pixelado") e cheio a partir de ~100. Com poucos desenhos, prefira `grid` ou `circle`.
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

| Serviço | Variável                       | Padrão / observação                                                                                  |
| ------- | ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| ambos   | `STORAGE`                      | qualquer valor ≠ `gcs` usa disco local                                                               |
| ambos   | `BUCKET`                       | obrigatória com `STORAGE=gcs`                                                                        |
| ambos   | `DATA_DIR`                     | `.data/` na raiz do repo                                                                             |
| ambos   | `PORT`                         | 8080 (draw) / 8081 (mcp); o Cloud Run injeta 8080                                                    |
| draw    | `TIMER_SECONDS`                | 150                                                                                                  |
| draw    | `WEB_ROOT`                     | `dist/web` se existir                                                                                |
| draw    | `ANTHROPIC_API_KEY`            | liga a ilustração pelo Claude (Secret Manager na nuvem)                                              |
| draw    | `ANTHROPIC_WORKSPACE_ID`       | só para chave de usuário (`sk-ant-usr-…`) sem workspace fixo; em produção prefira chave de workspace |
| draw    | `ILLUSTRATION_MODEL`           | `claude-opus-5-5`                                                                                    |
| draw    | `ILLUSTRATION_EFFORT`          | `medium`                                                                                             |
| draw    | `ILLUSTRATION_CONCURRENCY`     | 8                                                                                                    |
| draw    | `ILLUSTRATION`                 | `off` desliga mesmo com chave                                                                        |
| mcp     | `MCP_PATH_SECRET`              | `dev` no local; com `gcs`, obrigatória e com ≥ 16 caracteres                                         |
| mcp     | `SIGNED_URL_TTL_SECONDS`       | 3600                                                                                                 |
| mcp     | `ANTHROPIC_API_KEY`            | liga a cena única (`create_scene`); `ANTHROPIC_WORKSPACE_ID` se a chave for de usuário               |
| mcp     | `SCENE_MODEL` / `SCENE_EFFORT` | `claude-opus-5-5` / `high`                                                                           |
| mcp     | `PUBLIC_URL`                   | `http://localhost:8081` (só para as URLs do dev)                                                     |

---

## Segurança, privacidade e moderação

- **SVG é vetor de ataque:** `sanitizeSvg` usa o perfil SVG do DOMPurify e proíbe `script`, `foreignObject`, `style`, `use`, `a` e animações, além de handlers `on*` e **qualquer URL externa** (atributos e `url()` em estilos). Só passam referências `#id` e imagens raster em `data:` (que o pincel "Padrão" usa). A saída é XML re-serializado. O Canva recebe o PNG derivado, nunca o SVG.
- **Bucket:** privado, com _public access prevention_. Acesso externo só por signed URL de 1 h.
- **MCP:** a URL com segredo funciona como credencial (o claude.ai aceita conector sem auth ou com OAuth; header fixo está em beta). Troque o segredo depois do evento (`terraform apply -replace=random_password.mcp_path_secret`).
- **Abuso:** rate limit por aparelho (rajada de 3, depois 1 a cada 20 s) mais um limite **folgado** por IP (300, repondo 5/s), porque no Wi-Fi do evento a plateia inteira pode sair pelo mesmo IP. Os limites são por instância, em memória.
- **Claude como ilustrador:** só a imagem do desenho vai para a API da Anthropic (o @ não). O ilustrador também modera: desenhos impróprios voltam `flagged` e aparecem como "sinalizado" no contact sheet. Isso **não substitui** a moderação no palco, que vê a ilustração e o rabisco original lado a lado.
- **Privacidade (LGPD):** aviso na primeira tela, @ opcional e exclusão automática pelo ciclo de vida do bucket. O telão mostra **só a contagem**, nunca os @, que ainda não passaram por moderação.
- **Moderação:** feita pelo Claude no palco via `get_contact_sheet` + `exclude_drawing`, cobrindo o desenho **e** o @. As instruções do servidor MCP pedem para excluir na dúvida.

---

## Decisões tomadas

| Tema               | Decisão                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stack              | TypeScript ponta a ponta, monorepo npm workspaces, Node 24 (LTS)                                                                                                           |
| Serviços           | 2 Cloud Run: `draw` (front + API + telão, mesma origem, sem CORS) e `mcp`                                                                                                  |
| Pipeline           | GitHub Actions + Workload Identity Federation (sem chave JSON)                                                                                                             |
| Reenvio            | Cada envio vira objeto novo; o mosaico usa o último de cada pessoa (por aparelho)                                                                                          |
| Auth do MCP        | Conector sem auth do claude.ai, com segredo aleatório no path (Secret Manager)                                                                                             |
| Ferramentas extras | `get_contact_sheet` (moderação em lote), `compose_mosaic` + `preview_layout` (arte do Claude) e `render_mosaic` (reserva)                                                  |
| Mosaico            | Plano B: um único PNG no Canva. O PNG vem do `compose_mosaic` (layout híbrido: servidor posiciona, Claude cria a arte), com `render_mosaic` de reserva. Plano A descartado |
| Ilustração         | Só o Claude como IA: redesenho em SVG via API no envio, em segundo plano; o MCP renderiza e compõe                                                                         |
| Melhoramento       | Recortar/centralizar e traço mais grosso (vetor). Canva recebe PNG, não SVG                                                                                                |
| Projeto GCP        | `sauter-poc-genai`                                                                                                                                                         |
| @                  | Livre, digitado na hora, sem conexão com rede social nem validação externa                                                                                                 |
| Região             | `southamerica-east1`                                                                                                                                                       |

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
12. **`feDropShadow` some na sanitização sem aviso.** O DOMPurify parseia como HTML, e o parser só corrige a caixa de parte das tags SVG: `<feDropShadow>` virava `<fedropshadow>`, o resvg ignorava, e o filtro vazio fazia o elemento inteiro sumir (o título com sombra desaparecia). `restoreSvgTagCase` em `sanitize.ts` corrige depois da serialização.
13. **SVG dentro de JSON chega cortado.** Na primeira versão, o ilustrador pedia o SVG como campo de saída estruturada (JSON). De vez em quando uma aspa sem escape fechava a string e o SVG parava no meio de uma tag (1 em 3 chamadas num desenho), e a ilustração saía vazia. Por isso a resposta é `<meta>{json}</meta>` + `<svg>` cru, e `finishIllustration` recusa SVG sem `</svg>`.
14. **Erro de API não condena o desenho.** Chave sem workspace, sem crédito ou rate limit não gravam `failed`: o sweep tenta de novo (até 3 vezes). Só falhas do próprio desenho (SVG inválido duas vezes) são definitivas.
15. **Layout `circle` é uma grade recortada por um disco**, não anéis. Quadrados alinhados aos eixos em anéis se sobrepõem na diagonal.

---

## Status e próximos passos

### Feito

- [x] Monorepo, `shared`, API e front do `draw`, telão, servidor MCP com 7 ferramentas (inclui `compose_mosaic` e `preview_layout`), Dockerfiles, Terraform, CI/CD, runbook e roteiro do spike.
- [x] Testes (98) e qualidade passando: lint, format, typecheck e build.
- [x] Fluxo completo validado localmente: desenho no navegador com viewport mobile (lápis, spray, padrão, borracha, desfazer), seed de 22 desenhos, chamadas MCP via HTTP, contact sheet com ~62k caracteres e mosaico de 120 desenhos.
- [x] Runtime das imagens simulado com `npm ci --omit=dev` (os dois apps sobem e respondem).
- [x] `terraform fmt` e `validate` (sem `apply`).

### Pendente, na ordem sugerida

1. **Validar a ilustração com rabiscos reais:** chave da API → `node scripts/illustrate.mjs` sobre ~20 desenhos feitos no app (não as amostras, que já são ícones limpos). Ajustar `illustration-prompt.ts` e medir tempo e custo por desenho.
1. **Validar o plano B no Canva** (decidido: plano B) — [docs/spike-canva.md](docs/spike-canva.md), passos 1 e 4.
   - Precisa: conta do Canva autenticada no Claude (no Claude Code, `/mcp` → claude.ai Canva) e 10 PNGs em URLs públicas. O ideal é signed URL do GCS, para validar que o Canva aceita.
   - Amostras: `scripts/samples/*.svg` (rode `npm run dev` + `node scripts/seed.mjs` e use `.data/desenhos/*.png`).
   - Saída: preencher as linhas do plano B na tabela do doc.
1. **Projeto GCP: `sauter-poc-genai`** (confirmado em 27/11/2026). Ainda assim, só rode `terraform apply` ou deploy com o OK explícito do dono do projeto.
1. **Provisionar** conforme [infra/README.md](infra/README.md): bucket do state → `terraform apply` → variáveis do GitHub (`gh variable set …`).
1. **Testar o build das imagens** (não foi testado: o Docker Desktop estava parado): `docker build -f apps/draw/Dockerfile .` e `docker build -f apps/mcp/Dockerfile .`.
1. **Primeiro deploy** (Actions → Deploy → Run workflow) e smoke test: `node scripts/seed.mjs <draw_url> 3`, depois excluir os três pelo MCP.
1. **Conectar o MCP no claude.ai** com `terraform output -raw mcp_connector_url` (em Team/Enterprise, só o **Owner** adiciona). Ligar o Canva na mesma conta e testar o roteiro de prompts do [runbook](docs/runbook.md).
1. **Preparação do evento** (checklist no runbook): teste de carga (~200 envios em 2 min), ~20 desenhos de colegas, vídeo de backup, ensaio com celulares reais na rede do local, `min_instances=1` no dia.

### Melhorias opcionais (não bloqueiam)

- Suíte Playwright versionada (iPhone/Pixel). Hoje a validação mobile foi manual.
- Fazer o `deploy.yml` esperar a CI passar (hoje são workflows independentes).
- Cadastrar a página `/telao` com `?url=<link curto>` se houver encurtador ou domínio próprio.

### Questões em aberto (do RFC)

- Data e duração do slot, e quanto tempo cabe à demo (define `TIMER_SECONDS`).
- Público esperado (define o teste de carga e `max_instances`).
- Domínio próprio? O QR pode usar a URL `run.app`. (Projeto GCP já definido: `sauter-poc-genai`.)
- Qual conta do Canva e qual plano do Claude serão usados no palco?

Respondido: o @ é livre, digitado na hora, sem conexão com rede social. É normalizado para `[a-z0-9._]` (espaços e hífens somem).

---

## Convenções do projeto

- Código e identificadores em inglês; comentários, mensagens de UI, logs, docs e descrições das ferramentas MCP em **pt-BR**.
- Commits no padrão Conventional Commits (`feat(mcp): …`, `fix(draw): …`, `docs: …`).
- Antes de commitar: `npm run lint && npm run format:check && npm run typecheck && npm test && npm run build`.
- Nada de recurso criado no GCP sem confirmação explícita de quem é dono do projeto.
