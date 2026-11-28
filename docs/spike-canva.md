# Spike — conector do Canva

**Status:** decisão tomada em 27/11/2026: **plano B** (mosaico renderizado pelo `render_mosaic` e o Canva só na arte final). O plano A (grade montada dentro do Canva) foi descartado.
**Objetivo do teste que resta:** confirmar que o plano B funciona de ponta a ponta. Os passos 2 e 3 do roteiro (plano A) não precisam mais rodar.

## O que já se sabe pela documentação

- O conector oficial (`https://mcp.canva.com/mcp`) tem `upload_asset_from_url` (**limite de 30 por minuto**), `create_design` e edição por transação (`start_editing_transaction` → `perform_editing_operations` → `commit_editing_transaction`).
- Não há operação declarativa de grade: posicionar N imagens exigiria N operações de edição.
- Com 100 participantes, o plano A levaria mais de 3 minutos só de upload no palco. O plano B faz **um** upload.

## Roteiro do teste

Amostras: `scripts/samples/*.svg` (os PNGs saem de `node scripts/seed.mjs` + `.data/desenhos/*.png`, ou do bucket).

1. Publicar 10 PNGs em URLs temporárias (signed URL do GCS, para validar que o Canva aceita a query string longa).
2. `upload_asset_from_url` × 10: medir tempo total, erros e se os assets aparecem na conta.
3. `create_design` + transação de edição: inserir as 10 imagens, posicionar em grade e colocar o @ como texto abaixo de cada uma.
4. Plano B: subir um único PNG do `render_mosaic` e aplicar título, moldura e identidade do FING.
5. Registrar abaixo o resultado e a decisão.

## Resultado

| Passo                         | Resultado | Tempo | Observações |
| ----------------------------- | --------- | ----- | ----------- |
| Upload por signed URL         |           |       |             |
| 10 uploads seguidos           |           |       |             |
| Inserir e posicionar em grade |           |       |             |
| Plano B (1 PNG + arte final)  |           |       |             |

**Decisão:** plano B. Falta só validar os passos 1 e 4.
