# ---------------------------------------------------------------------------
# Role de execução da Lambda visitantes-api (a função em si vem na tarefa 2.3)
# ---------------------------------------------------------------------------
# Só o necessário: conectar ao DSQL como papel comum, enviar e-mail pelo SES a partir de um único
# remetente, ler os parâmetros /visitantes/* e escrever no próprio log group.

resource "aws_iam_role" "lambda_api" {
  name        = "${local.lambda_name}-role"
  description = "Execucao da Lambda ${local.lambda_name}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "lambda_api" {
  name = "${local.lambda_name}-policy"
  role = aws_iam_role.lambda_api.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${local.lambda_log_group_arn}:*"
      },
      {
        # DbConnect (papel app_user), nunca DbConnectAdmin: a Lambda não consegue entrar como admin
        Sid      = "DsqlConnect"
        Effect   = "Allow"
        Action   = ["dsql:DbConnect"]
        Resource = aws_dsql_cluster.main.arn
      },
      {
        # Convites e redefinição de senha. A identidade é criada em email.tf, sem configuration
        # set. Se um dia o envio usar um, o ARN dele também precisa entrar em Resource.
        Sid      = "SendEmail"
        Effect   = "Allow"
        Action   = ["ses:SendEmail"]
        Resource = local.ses_identity_arn
        Condition = {
          StringEquals = { "ses:FromAddress" = var.ses_from_address }
        }
      },
      {
        # SecureString com a chave gerenciada aws/ssm: a key policy dela já libera o Decrypt via SSM
        # para a conta, então não precisa de kms:Decrypt aqui
        Sid      = "ReadParameters"
        Effect   = "Allow"
        Action   = ["ssm:GetParameter"]
        Resource = local.ssm_parameters_arn
      },
    ]
  })
}
