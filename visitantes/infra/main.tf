# Infraestrutura do Sistema_Visitantes (visitantes.skillia.click). Ver README.md.
#
# Um único módulo, com um arquivo por assunto:
#   database.tf    Aurora DSQL e AWS Backup               (tarefa 2.1)
#   secrets.tf     parâmetros SecureString do SSM         (tarefa 2.1)
#   iam-lambda.tf  role de execução da Lambda             (tarefa 2.1)
#   edge.tf        ACM, S3, CloudFront, Route 53          (tarefa 2.3)
#   api.tf         Lambda, logs e API Gateway HTTP API    (tarefa 2.3)
#   email.tf       identidade SES e DNS do e-mail         (tarefa 2.4)
#   iam-deploy.tf  role OIDC de deploy do GitHub          (tarefa 2.4)
#   iam-migrate.tf role OIDC das migrations do GitHub     (tarefa 20.1)
#
# Não altera nenhum recurso do Pastoreio.

locals {
  name        = "visitantes"
  lambda_name = "visitantes-api"
  ssm_prefix  = "/visitantes"

  # ARNs montados (e não lidos dos recursos) para a policy ser conhecida já no "plan" e poder ser auditada.
  # O log group em si é criado junto com a Lambda (tarefa 2.3), com retenção de 30 dias.
  lambda_log_group_arn = "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/aws/lambda/${local.lambda_name}"
  ssm_parameters_arn   = "arn:aws:ssm:${var.aws_region}:${var.aws_account_id}:parameter${local.ssm_prefix}/*"
  ses_identity_arn     = "arn:aws:ses:${var.aws_region}:${var.aws_account_id}:identity/${var.ses_identity}"

  # O provider não exporta o endpoint; o formato é fixo: <identificador>.dsql.<região>.on.aws
  dsql_endpoint = "${aws_dsql_cluster.main.identifier}.dsql.${var.aws_region}.on.aws"

  # Única origem aceita pelo originGuard nos métodos que alteram dados (Req. 1.5)
  allowed_origin = "https://${var.domain_name}"
}
