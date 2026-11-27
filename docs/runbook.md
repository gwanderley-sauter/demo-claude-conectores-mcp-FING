# Runbook — dia do evento

## Uma semana antes

- [ ] `terraform apply` feito e as variáveis do GitHub configuradas ([infra/README.md](../infra/README.md)).
- [ ] Deploy dos dois serviços pelo `deploy.yml` (workflow_dispatch).
- [ ] Smoke test: `node scripts/seed.mjs <draw_url> 3`. Depois excluir os 3 de teste pelo MCP.
- [ ] Conector MCP adicionado no claude.ai com a saída `mcp_connector_url` (em planos Team/Enterprise, só o **Owner** da organização adiciona). Canva conectado na mesma conta.
- [ ] Teste de carga leve: ~200 envios em 2 minutos (k6 ou autocannon contra `POST /api/drawings`, com `x-client-id` diferentes). Observar latência e erros no Cloud Logging.
- [ ] Bucket pré-populado com ~20 desenhos de colegas, feitos pelo app real.
- [ ] Vídeo de backup gravado com o fluxo completo (QR → desenho → Claude → Canva).
- [ ] Ensaio com celulares reais (iOS e Android) **na rede do local**, se possível.

## No dia, antes da palestra

- [ ] `min_instances = 1` nos dois serviços (`terraform apply -var min_instances=1`) para evitar cold start.
- [ ] Abrir `<draw_url>/telao` no telão (ou `?url=<link curto>` se houver encurtador). Conferir o QR com um celular.
- [ ] Conferir se o Wi-Fi do local aguenta. Se não aguentar, orientar a plateia a usar 4G.
- [ ] Nova conversa no claude.ai, com o conector MCP e o Canva ativos. Testar `list_drawings`.

## Roteiro no palco

1. Luís apresenta conectores e MCP. O QR aparece (slide ou `/telao`).
2. A plateia desenha (timer de 2:30). O contador do `/telao` sobe ao vivo.
3. No Claude: **"Liste os desenhos do FING."** Aparece a chamada ao MCP próprio.
4. **"Modere os desenhos, descarte os impróprios e monte um mosaico no Canva com o @ de cada um."**
   - O Claude usa `get_contact_sheet` (moderação visual em lote) e `exclude_drawing`.
   - Depois `render_mosaic`, e o Canva recebe o PNG via `upload_asset_from_url` (plano B), ou a grade é montada dentro do Canva (plano A, conforme o [spike](spike-canva.md)).
5. O mosaico vai para o telão. Fechamento com QR para o resultado final.

Se algo travar: seguir com o bucket pré-populado ou passar o vídeo de backup.

## Depois do evento

- [ ] `min_instances = 0`.
- [ ] Trocar o segredo do MCP: `terraform apply -replace=random_password.mcp_path_secret`, e remover o conector antigo do claude.ai.
- [ ] Confirmar a regra de ciclo de vida do bucket (`retention_days`). Ou `terraform destroy` se a demo não for reaproveitada.
