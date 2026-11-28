# Os serviços nascem com uma imagem placeholder; o pipeline (deploy.yml)
# é dono da imagem, por isso ela é ignorada nas mudanças.

locals {
  placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
}

resource "google_cloud_run_v2_service" "draw" {
  name                = "mosaico-draw"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account                  = google_service_account.draw.email
    max_instance_request_concurrency = 80

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = 10
    }

    containers {
      image = local.placeholder_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        # As ilustrações rodam em segundo plano, depois da resposta do upload: sem CPU
        # sempre alocada, o Cloud Run estrangula a instância e a fila para.
        cpu_idle = !var.illustration_enabled
      }

      env {
        name  = "STORAGE"
        value = "gcs"
      }
      env {
        name  = "BUCKET"
        value = google_storage_bucket.drawings.name
      }
      env {
        name  = "TIMER_SECONDS"
        value = tostring(var.timer_seconds)
      }
      env {
        name  = "ILLUSTRATION_MODEL"
        value = var.illustration_model
      }
      env {
        name  = "ILLUSTRATION_CONCURRENCY"
        value = tostring(var.illustration_concurrency)
      }
      dynamic "env" {
        for_each = var.illustration_enabled ? [1] : []
        content {
          name = "ANTHROPIC_API_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.anthropic_api_key.secret_id
              version = "latest"
            }
          }
        }
      }

      startup_probe {
        http_get {
          path = "/healthz"
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [google_project_service.apis]
}

resource "google_cloud_run_v2_service" "mcp" {
  name                = "mosaico-mcp"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account = google_service_account.mcp.email
    timeout         = "300s"

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = 3
    }

    containers {
      image = local.placeholder_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        # A cena (create_scene) roda minutos em segundo plano, depois da resposta da ferramenta.
        cpu_idle = !var.illustration_enabled
      }

      env {
        name  = "STORAGE"
        value = "gcs"
      }
      env {
        name  = "BUCKET"
        value = google_storage_bucket.drawings.name
      }
      env {
        name  = "SIGNED_URL_TTL_SECONDS"
        value = "3600"
      }
      env {
        name = "MCP_PATH_SECRET"
        # Versão fixa (e não "latest"): ao rotacionar o segredo, o apply
        # muda o template e o Cloud Run sobe uma revisão nova sozinho.
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.mcp_path_secret.secret_id
            version = google_secret_manager_secret_version.mcp_path_secret.version
          }
        }
      }
      dynamic "env" {
        for_each = var.illustration_enabled ? [1] : []
        content {
          name = "ANTHROPIC_API_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.anthropic_api_key.secret_id
              version = "latest"
            }
          }
        }
      }

    }
  }

  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [
    google_project_service.apis,
    google_secret_manager_secret_version.mcp_path_secret,
    google_secret_manager_secret_iam_member.mcp_secret_accessor,
  ]
}

# Acesso público aos dois serviços. O MCP é protegido pelo segredo no path.
resource "google_cloud_run_v2_service_iam_member" "draw_public" {
  name     = google_cloud_run_v2_service.draw.name
  location = google_cloud_run_v2_service.draw.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_cloud_run_v2_service_iam_member" "mcp_public" {
  name     = google_cloud_run_v2_service.mcp.name
  location = google_cloud_run_v2_service.mcp.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
