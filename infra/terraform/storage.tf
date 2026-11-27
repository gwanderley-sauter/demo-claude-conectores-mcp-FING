locals {
  bucket_name = var.bucket_name != "" ? var.bucket_name : "${var.project_id}-mosaico-fing"
}

# Desenhos em desenhos/ e mosaicos renderizados em mosaicos/.
# Bucket privado: acesso externo só por signed URL emitida pelo servidor MCP.
resource "google_storage_bucket" "drawings" {
  name     = local.bucket_name
  location = var.region

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = true

  lifecycle_rule {
    condition {
      age = var.retention_days
    }
    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_artifact_registry_repository" "mosaico" {
  repository_id = "mosaico"
  location      = var.region
  format        = "DOCKER"
  description   = "Imagens dos serviços mosaico-draw e mosaico-mcp."

  depends_on = [google_project_service.apis]
}
