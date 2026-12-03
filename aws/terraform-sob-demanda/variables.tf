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
  description = "Conta do app (EC2, CloudFront, Route 53)"
  type        = string
  default     = "697697503238"
}

variable "distribution_id" {
  description = "Distribuição CloudFront existente do pg.skillia.click (não gerenciada aqui)"
  type        = string
  default     = "E18FIBR7JAH4S0"
}

variable "instance_id" {
  description = "EC2 do app (pastoreio). A Lambda só pode ligar e consultar ESTA instância"
  type        = string
  default     = "i-0e4a3b4da24b60aa2"
}

variable "hosted_zone_id" {
  description = "Zona skillia.click no Route 53"
  type        = string
  default     = "Z00559931R9DTDEAYXIBP"
}

variable "origin_record_name" {
  description = "Registro A que aponta para a EC2 enquanto ela roda e para um IP sumidouro quando para (minúsculas, sem ponto final). NAO usar origin.skillia.click, que já existe e está em uso/obsoleto."
  type        = string
  default     = "pg-origin.skillia.click"

  validation {
    condition     = can(regex("^[a-z0-9.-]+$", var.origin_record_name)) && !endswith(var.origin_record_name, ".")
    error_message = "Use minúsculas e sem ponto final (exigência da condição de IAM do Route 53)."
  }
}

variable "record_ttl" {
  description = "TTL (s) do registro. Baixo, para o CloudFront enxergar a EC2 logo depois que ela liga"
  type        = number
  default     = 30
}

variable "github_role_name" {
  description = "Role do GitHub Actions (OIDC) que faz o deploy; recebe permissão de LIGAR a EC2 antes do deploy"
  type        = string
  default     = "github"
}

variable "grant_github_start_permission" {
  description = "Anexa à role do GitHub a permissão ec2:StartInstances (somente nesta instância)"
  type        = bool
  default     = true
}
