variable "project_id" {
  description = "ID do projeto GCP onde a demo roda."
  type        = string
}

variable "region" {
  description = "Região do Cloud Run, do bucket e do Artifact Registry."
  type        = string
  default     = "southamerica-east1"
}

variable "bucket_name" {
  description = "Nome do bucket dos desenhos. Vazio usa \"<project_id>-mosaico-fing\"."
  type        = string
  default     = ""
}

variable "retention_days" {
  description = "Dias até a regra de ciclo de vida apagar desenhos e mosaicos."
  type        = number
  default     = 7
}

variable "min_instances" {
  description = "Instâncias mínimas dos dois serviços. Use 1 no dia do evento e 0 depois."
  type        = number
  default     = 0
}

variable "timer_seconds" {
  description = "Duração do timer de desenho no app, em segundos."
  type        = number
  default     = 150
}

variable "github_repository" {
  description = "Repositório (owner/nome) autorizado a fazer deploy via Workload Identity Federation."
  type        = string
  default     = "gwanderley-sauter/demo-claude-conectores-mcp-FING"
}
