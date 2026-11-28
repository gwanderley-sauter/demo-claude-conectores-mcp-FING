# Segredo que compõe o path do conector MCP (/mcp/<segredo>).
# Para rotacionar depois do evento:
#   terraform apply -replace=random_password.mcp_path_secret
resource "random_password" "mcp_path_secret" {
  length  = 32
  special = false
}

resource "google_secret_manager_secret" "mcp_path_secret" {
  secret_id = "mosaico-mcp-path-secret"

  replication {
    auto {}
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "mcp_path_secret" {
  secret      = google_secret_manager_secret.mcp_path_secret.id
  secret_data = random_password.mcp_path_secret.result
}

# Chave da API do Claude usada pelo mosaico-draw para redesenhar os desenhos.
# O Terraform cria só o secret; o valor entra à mão, fora do state:
#   printf '%s' "$ANTHROPIC_API_KEY" | gcloud secrets versions add mosaico-anthropic-api-key --data-file=-
resource "google_secret_manager_secret" "anthropic_api_key" {
  secret_id = "mosaico-anthropic-api-key"

  replication {
    auto {}
  }

  depends_on = [google_project_service.apis]
}
