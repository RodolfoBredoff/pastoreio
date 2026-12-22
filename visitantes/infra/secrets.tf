# ---------------------------------------------------------------------------
# Segredos no SSM Parameter Store (SecureString com a chave gerenciada aws/ssm) — Req. 16.7
# ---------------------------------------------------------------------------
# Nenhum valor fica no repositório. Os dois são gerados aqui, de formas diferentes:
#
# origin-verify-secret: random_password comum, cujo valor fica só no terraform.tfstate local
#   (fora do git). O CloudFront (tarefa 2.3, neste mesmo módulo) precisa do valor para enviar o
#   cabeçalho X-Origin-Verify, e o custom_header do CloudFront não tem argumento write-only.
#   Então o valor iria para o estado de qualquer jeito. Trocar o segredo:
#     terraform apply -replace=random_password.origin_verify
#   (atualiza o SSM e, depois da 2.3, o CloudFront; a Lambda pega o novo valor quando renovar o cache).
#
# session-pepper: só a Lambda usa, lendo do SSM. É gerado por um recurso efêmero e gravado pelo
#   argumento write-only value_wo, então não fica nem no plano nem no estado. Trocar o pepper:
#   incrementar value_wo_version abaixo e aplicar. Todas as sessões abertas deixam de valer.

resource "random_password" "origin_verify" {
  length  = 48
  special = false # vai em cabeçalho HTTP
}

resource "aws_ssm_parameter" "origin_verify_secret" {
  name        = "${local.ssm_prefix}/origin-verify-secret"
  description = "Valor do cabecalho X-Origin-Verify enviado pelo CloudFront a API (Req. 1.5)"
  type        = "SecureString"
  value       = random_password.origin_verify.result
}

ephemeral "random_password" "session_pepper" {
  length  = 64
  special = false
}

resource "aws_ssm_parameter" "session_pepper" {
  name             = "${local.ssm_prefix}/session-pepper"
  description      = "Pepper do hash dos tokens de sessao (SHA-256(token + pepper))"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.session_pepper.result
  value_wo_version = 1
}
