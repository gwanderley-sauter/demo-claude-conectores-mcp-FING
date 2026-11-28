#!/usr/bin/env bash
# Deploy sem contas de serviço próprias: os dois Cloud Run rodam com a conta padrão
# do Compute, as imagens saem do Cloud Build e os segredos vão como variável de
# ambiente (sem Secret Manager). Use quando não houver permissão para o Terraform
# completo (iam.serviceAccountAdmin, iam.roleAdmin, secretmanager.admin, WIF).
#
#   scripts/deploy-sem-sa.sh                      # build + deploy dos dois serviços
#   MIN_INSTANCES=1 scripts/deploy-sem-sa.sh      # dia do evento
#   ANTHROPIC_API_KEY=… [ANTHROPIC_WORKSPACE_ID=…] CLAUDE=on scripts/deploy-sem-sa.sh
#
# Atenção: com variáveis de ambiente, o segredo do conector e a chave da API ficam
# visíveis para quem tem leitura no projeto. Troque os dois depois do evento.
set -euo pipefail

PROJECT_ID=${PROJECT_ID:-sauter-poc-genai}
REGION=${REGION:-southamerica-east1}
BUCKET=${BUCKET:-${PROJECT_ID}-mosaico-fing}
MIN_INSTANCES=${MIN_INSTANCES:-0}
TIMER_SECONDS=${TIMER_SECONDS:-150}
CLAUDE=${CLAUDE:-off}

REPO="${REGION}-docker.pkg.dev/${PROJECT_ID}/mosaico"
TAG=$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . ':!infra/terraform' || echo "-dirty")
NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
RUNTIME_SA="${NUMBER}-compute@developer.gserviceaccount.com"
# URL determinística do Cloud Run: conhecida antes do primeiro deploy (o MCP precisa dela).
MCP_URL="https://mosaico-mcp-${NUMBER}.${REGION}.run.app"

echo "==> Build das imagens ${REPO}/{draw,mcp}:${TAG}"
gcloud builds submit . --project "$PROJECT_ID" --config infra/cloudbuild.yaml \
  --substitutions "_REPO=${REPO},_TAG=${TAG}"

common=(--project "$PROJECT_ID" --region "$REGION" --service-account "$RUNTIME_SA"
  --allow-unauthenticated --cpu 1 --memory 1Gi --min-instances "$MIN_INSTANCES" --quiet)

claude_env=""
cpu_flag=(--cpu-throttling)
if [ "$CLAUDE" = "on" ]; then
  : "${ANTHROPIC_API_KEY:?CLAUDE=on exige ANTHROPIC_API_KEY}"
  claude_env=",ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}"
  [ -n "${ANTHROPIC_WORKSPACE_ID:-}" ] && claude_env+=",ANTHROPIC_WORKSPACE_ID=${ANTHROPIC_WORKSPACE_ID}"
  # Ilustrações e cena rodam depois da resposta: CPU sempre alocada.
  cpu_flag=(--no-cpu-throttling)
fi

echo "==> Deploy mosaico-draw"
gcloud run deploy mosaico-draw "${common[@]}" "${cpu_flag[@]}" \
  --image "${REPO}/draw:${TAG}" --max-instances 10 --concurrency 80 \
  --set-env-vars "STORAGE=gcs,BUCKET=${BUCKET},TIMER_SECONDS=${TIMER_SECONDS}${claude_env}"

# Reaproveita o segredo do conector de um deploy anterior (trocar quebra o conector no claude.ai).
SECRET=$(gcloud run services describe mosaico-mcp --project "$PROJECT_ID" --region "$REGION" \
  --format='value(spec.template.spec.containers[0].env)' 2>/dev/null |
  grep -o "'name': 'MCP_PATH_SECRET', 'value': '[^']*'" | sed "s/.*'value': '//; s/'$//" || true)
if [ -z "$SECRET" ]; then
  SECRET=$(node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))")
  echo "==> Segredo novo para o conector MCP"
fi

echo "==> Deploy mosaico-mcp"
gcloud run deploy mosaico-mcp "${common[@]}" "${cpu_flag[@]}" \
  --image "${REPO}/mcp:${TAG}" --max-instances 5 --concurrency 80 --timeout 300 \
  --set-env-vars "STORAGE=gcs,BUCKET=${BUCKET},SIGNED_URL_TTL_SECONDS=3600,URL_SIGNING=self,PUBLIC_URL=${MCP_URL},MCP_PATH_SECRET=${SECRET}${claude_env}"

DRAW_URL=$(gcloud run services describe mosaico-draw --project "$PROJECT_ID" --region "$REGION" --format='value(status.url)')
echo
echo "App de desenho:  ${DRAW_URL}"
echo "Telão:           ${DRAW_URL}/telao"
echo "Conector MCP:    ${MCP_URL}/mcp/${SECRET}"
