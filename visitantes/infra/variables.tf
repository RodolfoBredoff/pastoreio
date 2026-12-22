variable "aws_profile" {
  description = "Perfil da AWS CLI (SSO) usado para aplicar"
  type        = string
  default     = "pastoreio"
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "aws_account_id" {
  description = "Conta do app (a mesma do Pastoreio: CloudFront, Route 53, SES)"
  type        = string
  default     = "697697503238"
}

variable "backup_schedule" {
  description = "Agenda do backup diário do DSQL (interpretada em America/Sao_Paulo)"
  type        = string
  default     = "cron(0 3 * * ? *)"
}

variable "backup_retention_days" {
  description = "Dias de retenção de cada backup (Req. 16.5 exige pelo menos 30)"
  type        = number
  default     = 35

  validation {
    condition     = var.backup_retention_days >= 30
    error_message = "A retenção precisa ser de pelo menos 30 dias (Req. 16.5)."
  }
}

variable "ses_identity" {
  description = "Identidade do SES usada como remetente (configurada na tarefa 2.4)"
  type        = string
  default     = "skillia.click"
}

variable "ses_from_address" {
  description = "Único endereço From que a Lambda pode usar"
  type        = string
  default     = "nao-responder@skillia.click"
}

# ---------------------------------------------------------------------------
# Borda e API (tarefa 2.3)
# ---------------------------------------------------------------------------

variable "domain_name" {
  description = "Subdomínio do Portal_Visitantes (Req. 1.1)"
  type        = string
  default     = "visitantes.skillia.click"
}

variable "hosted_zone_name" {
  description = "Zona pública do Route 53 que já existe na conta (não é gerenciada aqui)"
  type        = string
  default     = "skillia.click"
}

variable "web_bucket_name" {
  description = "Bucket privado com os arquivos estáticos do portal"
  type        = string
  default     = "pastoreio-visitantes-web"
}

variable "api_throttling_rate_limit" {
  description = "Limite do estágio do API Gateway, em requisições por segundo"
  type        = number
  default     = 20
}

variable "api_throttling_burst_limit" {
  description = "Rajada máxima do estágio do API Gateway"
  type        = number
  default     = 40
}

variable "lambda_log_retention_days" {
  description = "Retenção do log group /aws/lambda/visitantes-api"
  type        = number
  default     = 30
}

# ---------------------------------------------------------------------------
# E-mail e deploy (tarefa 2.4)
# ---------------------------------------------------------------------------

variable "ses_mail_from_subdomain" {
  description = "Subdomínio do MAIL FROM próprio do SES (bounce.skillia.click). Não pode receber e-mail nem ser usado como From."
  type        = string
  default     = "bounce"
}

variable "github_repository" {
  description = "Repositório (dono/nome) cujo workflow pode assumir a role de deploy"
  type        = string
  default     = "RodolfoBredoff/pastoreio"
}

variable "github_deploy_branch" {
  description = "Único branch cujos jobs podem assumir a role de deploy"
  type        = string
  default     = "main"
}
