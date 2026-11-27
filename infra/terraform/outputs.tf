output "draw_url" {
  description = "URL do app de desenho (destino do QR Code)."
  value       = google_cloud_run_v2_service.draw.uri
}

output "mcp_base_url" {
  description = "URL base do servidor MCP, sem o segredo."
  value       = google_cloud_run_v2_service.mcp.uri
}

output "mcp_connector_url" {
  description = "URL completa para cadastrar o conector customizado no claude.ai."
  value       = "${google_cloud_run_v2_service.mcp.uri}/mcp/${random_password.mcp_path_secret.result}"
  sensitive   = true
}

output "mcp_path_secret" {
  description = "Segredo do path do MCP."
  value       = random_password.mcp_path_secret.result
  sensitive   = true
}

output "bucket_name" {
  description = "Bucket dos desenhos e mosaicos."
  value       = google_storage_bucket.drawings.name
}

output "wif_provider" {
  description = "Nome completo do provider de WIF (variável GCP_WIF_PROVIDER no GitHub)."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "deployer_sa_email" {
  description = "SA de deploy (variável GCP_DEPLOY_SA no GitHub)."
  value       = google_service_account.deployer.email
}

output "artifact_registry_repo" {
  description = "Prefixo das imagens Docker."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.mosaico.repository_id}"
}
