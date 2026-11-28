# --- Contas de serviço de runtime ---

resource "google_service_account" "draw" {
  account_id   = "mosaico-draw"
  display_name = "Mosaico ao Vivo - app de desenho"

  depends_on = [google_project_service.apis]
}

resource "google_service_account" "mcp" {
  account_id   = "mosaico-mcp"
  display_name = "Mosaico ao Vivo - servidor MCP"

  depends_on = [google_project_service.apis]
}

# draw: grava desenhos e lista o bucket para o contador do telão.
resource "google_storage_bucket_iam_member" "draw_creator" {
  bucket = google_storage_bucket.drawings.name
  role   = "roles/storage.objectCreator"
  member = google_service_account.draw.member
}

resource "google_storage_bucket_iam_member" "draw_viewer" {
  bucket = google_storage_bucket.drawings.name
  role   = "roles/storage.objectViewer"
  member = google_service_account.draw.member
}

# mcp: lê os desenhos e atualiza metadata (exclude_drawing).
resource "google_project_iam_custom_role" "mcp_objects" {
  role_id     = "mosaicoMcpObjects"
  title       = "Mosaico MCP - leitura e metadata de objetos"
  description = "Lê e lista desenhos, e atualiza a metadata para marcar exclusões."
  permissions = [
    "storage.objects.get",
    "storage.objects.list",
    "storage.objects.update",
  ]
}

resource "google_storage_bucket_iam_member" "mcp_objects" {
  bucket = google_storage_bucket.drawings.name
  role   = google_project_iam_custom_role.mcp_objects.id
  member = google_service_account.mcp.member
}

# mcp: grava somente sob mosaicos/ (render_mosaic).
resource "google_storage_bucket_iam_member" "mcp_mosaic_creator" {
  bucket = google_storage_bucket.drawings.name
  role   = "roles/storage.objectCreator"
  member = google_service_account.mcp.member

  condition {
    title      = "somente-mosaicos"
    expression = "resource.name.startsWith(\"projects/_/buckets/${google_storage_bucket.drawings.name}/objects/mosaicos/\")"
  }
}

# mcp: assina signed URLs v4 via IAM signBlob, sem chave JSON.
resource "google_service_account_iam_member" "mcp_self_token_creator" {
  service_account_id = google_service_account.mcp.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = google_service_account.mcp.member
}

resource "google_secret_manager_secret_iam_member" "mcp_secret_accessor" {
  secret_id = google_secret_manager_secret.mcp_path_secret.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.mcp.member
}

# draw: lê a chave da API do Claude (redesenho dos desenhos).
resource "google_secret_manager_secret_iam_member" "draw_anthropic_key_accessor" {
  secret_id = google_secret_manager_secret.anthropic_api_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.draw.member
}

# mcp: lê a chave da API do Claude (create_scene).
resource "google_secret_manager_secret_iam_member" "mcp_anthropic_key_accessor" {
  secret_id = google_secret_manager_secret.anthropic_api_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.mcp.member
}

# --- Conta de serviço de deploy (GitHub Actions via WIF) ---

resource "google_service_account" "deployer" {
  account_id   = "mosaico-deployer"
  display_name = "Mosaico ao Vivo - deploy pelo GitHub Actions"

  depends_on = [google_project_service.apis]
}

# Só nos dois serviços do mosaico: o projeto é compartilhado com outras demos.
resource "google_cloud_run_v2_service_iam_member" "deployer_run_developer" {
  for_each = {
    draw = google_cloud_run_v2_service.draw.name
    mcp  = google_cloud_run_v2_service.mcp.name
  }

  location = var.region
  name     = each.value
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}

resource "google_artifact_registry_repository_iam_member" "deployer_writer" {
  location   = google_artifact_registry_repository.mosaico.location
  repository = google_artifact_registry_repository.mosaico.name
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

resource "google_service_account_iam_member" "deployer_acts_as_draw" {
  service_account_id = google_service_account.draw.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}

resource "google_service_account_iam_member" "deployer_acts_as_mcp" {
  service_account_id = google_service_account.mcp.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}
