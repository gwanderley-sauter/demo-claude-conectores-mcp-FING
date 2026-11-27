terraform {
  required_version = ">= 1.6"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # Configuração parcial: o bucket do state é passado no init.
  #   terraform init -backend-config="bucket=<bucket-do-state>"
  backend "gcs" {
    prefix = "mosaico-ao-vivo"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
