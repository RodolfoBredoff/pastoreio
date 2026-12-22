output "dsql_cluster_identifier" {
  description = "Identificador do cluster Aurora DSQL"
  value       = aws_dsql_cluster.main.identifier
}

output "dsql_cluster_arn" {
  value = aws_dsql_cluster.main.arn
}

output "dsql_endpoint" {
  description = "Host para o pg e para o @aws-sdk/dsql-signer (porta 5432, banco postgres, TLS)"
  value       = local.dsql_endpoint
}

output "lambda_role_arn" {
  description = "Role da Lambda; usar em: AWS IAM GRANT app_user TO '<este ARN>' (migrations, tarefa 2.2)"
  value       = aws_iam_role.lambda_api.arn
}

output "lambda_role_name" {
  value = aws_iam_role.lambda_api.name
}

output "ssm_origin_verify_secret_name" {
  value = aws_ssm_parameter.origin_verify_secret.name
}

output "ssm_session_pepper_name" {
  value = aws_ssm_parameter.session_pepper.name
}

output "backup_vault_name" {
  value = aws_backup_vault.main.name
}

output "backup_plan_id" {
  value = aws_backup_plan.daily.id
}

output "backup_role_arn" {
  description = "Role do AWS Backup; também serve para a restauração de teste (tarefa 20.3)"
  value       = aws_iam_role.backup.arn
}

# ---------------------------------------------------------------------------
# Borda e API (tarefa 2.3). Usados pelo CI (20.1) e pela role de deploy do GitHub (2.4).
# ---------------------------------------------------------------------------

output "site_url" {
  value = local.allowed_origin
}

output "lambda_function_name" {
  description = "Lambda da API (o CI publica o código com aws lambda update-function-code)"
  value       = aws_lambda_function.api.function_name
}

output "lambda_function_arn" {
  description = "Recurso de lambda:UpdateFunctionCode na role de deploy (2.4)"
  value       = aws_lambda_function.api.arn
}

output "lambda_log_group_name" {
  value = aws_cloudwatch_log_group.api.name
}

output "web_bucket_name" {
  description = "Destino do aws s3 sync do portal (CI)"
  value       = aws_s3_bucket.web.bucket
}

output "web_bucket_arn" {
  value = aws_s3_bucket.web.arn
}

output "cloudfront_distribution_id" {
  description = "Para aws cloudfront create-invalidation (CI)"
  value       = aws_cloudfront_distribution.web.id
}

output "cloudfront_distribution_arn" {
  description = "Recurso de cloudfront:CreateInvalidation na role de deploy (2.4)"
  value       = aws_cloudfront_distribution.web.arn
}

output "cloudfront_domain_name" {
  value = aws_cloudfront_distribution.web.domain_name
}

output "api_gateway_id" {
  value = aws_apigatewayv2_api.api.id
}

output "api_gateway_endpoint" {
  description = "Endpoint direto do API Gateway. Sem o X-Origin-Verify, a Lambda responde 403 (smoke test 20.3)"
  value       = aws_apigatewayv2_api.api.api_endpoint
}

output "acm_certificate_arn" {
  value = aws_acm_certificate.web.arn
}

# ---------------------------------------------------------------------------
# E-mail e deploy (tarefa 2.4)
# ---------------------------------------------------------------------------

output "ses_identity_arn" {
  description = "Identidade do SES; é o Resource do ses:SendEmail da role da Lambda"
  value       = aws_sesv2_email_identity.main.arn
}

output "ses_dkim_status" {
  description = "Status do Easy DKIM na última leitura (PENDING logo depois do apply; SUCCESS quando o SES achar os CNAMEs)"
  value       = aws_sesv2_email_identity.main.dkim_signing_attributes[0].status
}

output "ses_verified_for_sending" {
  value = aws_sesv2_email_identity.main.verified_for_sending_status
}

output "ses_mail_from_domain" {
  value = aws_sesv2_email_identity_mail_from_attributes.main.mail_from_domain
}

output "github_deploy_role_arn" {
  description = "role-to-assume do aws-actions/configure-aws-credentials no visitantes.yml (tarefa 20.1)"
  value       = aws_iam_role.github_deploy.arn
}

output "github_migrate_role_arn" {
  description = "role-to-assume do job migrate do visitantes.yml: só dsql:DbConnectAdmin no cluster (tarefa 20.1)"
  value       = aws_iam_role.github_migrate.arn
}
