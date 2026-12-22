# ---------------------------------------------------------------------------
# E-mail: identidade skillia.click no SES (tarefa 2.4) — Req. 3.6, 4.1
# ---------------------------------------------------------------------------
# A Lambda envia convites e redefinições de senha a partir de nao-responder@skillia.click
# (iam-lambda.tf só libera esse From). Aqui ficam a identidade de domínio e o DNS dela:
#   - Easy DKIM (RSA 2048): 3 CNAMEs <token>._domainkey.skillia.click. Com eles o SES verifica o
#     domínio e assina as mensagens com d=skillia.click, alinhado com o From (DMARC passa por DKIM).
#   - MAIL FROM próprio (bounce.skillia.click): MX para o SES receber os bounces e SPF nesse
#     subdomínio. Com ele, o SPF também fica alinhado com o From. Se o MX sumir, o SES volta a usar
#     o MAIL FROM padrão (amazonses.com) em vez de parar de enviar.
#   - DMARC p=none em _dmarc.skillia.click: só sinaliza a política, sem bloquear nada.
# Sem configuration set: o design não pede eventos de envio, e bounces e reclamações já caem na
# lista de supressão da conta (BOUNCE e COMPLAINT, ligada por padrão). Por isso a policy da Lambda
# continua só com o ARN da identidade.
#
# Antes de escrever, a zona foi lida (só leitura, dezembro de 2026): não havia TXT, MX nem DMARC no
# apex, nem registros em bounce.skillia.click ou *._domainkey. Os registros abaixo não usam
# allow_overwrite: se algum já existir, o apply falha em vez de sobrescrever.
#
# A saída do sandbox do SES é um pedido à AWS e não é feita pelo Terraform (ver README.md).

locals {
  ses_mail_from_domain = "${var.ses_mail_from_subdomain}.${var.ses_identity}"
}

resource "aws_sesv2_email_identity" "main" {
  email_identity = var.ses_identity

  dkim_signing_attributes {
    next_signing_key_length = "RSA_2048_BIT"
  }
}

# O SES sempre gera 3 tokens no Easy DKIM. count (e não for_each) porque os tokens só existem
# depois do apply.
resource "aws_route53_record" "ses_dkim" {
  count = 3

  zone_id = data.aws_route53_zone.main.zone_id
  name    = "${aws_sesv2_email_identity.main.dkim_signing_attributes[0].tokens[count.index]}._domainkey.${var.ses_identity}"
  type    = "CNAME"
  ttl     = 1800
  records = ["${aws_sesv2_email_identity.main.dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"]
}

resource "aws_sesv2_email_identity_mail_from_attributes" "main" {
  email_identity         = aws_sesv2_email_identity.main.email_identity
  mail_from_domain       = local.ses_mail_from_domain
  behavior_on_mx_failure = "USE_DEFAULT_VALUE"
}

resource "aws_route53_record" "ses_mail_from_mx" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = local.ses_mail_from_domain
  type    = "MX"
  ttl     = 1800
  records = ["10 feedback-smtp.${var.aws_region}.amazonses.com"]
}

resource "aws_route53_record" "ses_mail_from_spf" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = local.ses_mail_from_domain
  type    = "TXT"
  ttl     = 1800
  records = ["v=spf1 include:amazonses.com ~all"]
}

# Vale para o domínio inteiro (e para subdomínios sem DMARC próprio). p=none não muda a entrega de
# nenhuma mensagem; endurecer para quarantine/reject é uma decisão separada.
resource "aws_route53_record" "dmarc" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = "_dmarc.${var.ses_identity}"
  type    = "TXT"
  ttl     = 1800
  records = ["v=DMARC1; p=none"]
}
