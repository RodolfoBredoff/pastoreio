terraform {
  # 1.11+ por causa do argumento write-only (value_wo) e do recurso efêmero usados em secrets.tf
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
    # Pacote provisório da Lambda (api.tf). Mesma versão usada em aws/terraform-lista-presenca.
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }

  # Estado local e próprio (visitantes/infra/terraform.tfstate), separado dos estados do Pastoreio
  # em aws/terraform*. Fica fora do git via visitantes/infra/.gitignore.
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  # Trava de segurança: só aplica na conta do app (nunca na conta do usuário "terraform" do [default])
  allowed_account_ids = [var.aws_account_id]

  default_tags {
    tags = {
      Project   = "visitantes"
      Component = "infra"
      ManagedBy = "terraform"
    }
  }
}
