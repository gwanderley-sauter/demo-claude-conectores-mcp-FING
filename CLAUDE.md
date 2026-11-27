# CLAUDE.md

Demo "Mosaico ao Vivo" (FING): a plateia desenha no celular, o Claude lê os desenhos por um servidor MCP próprio e monta um mosaico com o conector do Canva.

**Leia o [README.md](README.md) antes de qualquer mudança.** Ele traz arquitetura, status, pendências na ordem sugerida e a seção "Armadilhas conhecidas", com as decisões que parecem estranhas no código. Não desfaça nenhuma delas sem ler o motivo.

## Comandos

- `npm run dev`: API :8080, Vite :5173, MCP :8081 (MCP em `http://localhost:8081/mcp/dev`), com store em disco em `.data/`.
- `node scripts/seed.mjs [url] [n]`: envia desenhos de exemplo.
- Antes de commitar: `npm run lint && npm run format:check && npm run typecheck && npm test && npm run build`.
- Depois de mudar `packages/shared`, rode `npm run build -w @mosaico/shared`. Os apps consomem `dist/`; os testes usam o código-fonte.

## Regras

- Não crie, altere nem destrua recursos no GCP (`terraform apply`, `gcloud … create`, deploy) sem confirmação explícita do dono do projeto. O projeto da demo ainda não foi confirmado.
- Código em inglês; comentários, UI, logs, docs e descrições das ferramentas MCP em pt-BR.
- Commits em Conventional Commits.
- Imagens devolvidas pelas ferramentas MCP precisam passar por `compactForClaude` (limite de ~150 mil caracteres por resultado no claude.ai).
