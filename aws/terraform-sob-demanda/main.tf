# EC2 sob demanda: liga quando alguém acessa e desliga sozinha após 10 min sem uso.
# Ver docs/SOB_DEMANDA.md.
#
# Esta pasta cria SOMENTE recursos novos (Lambda, role, URL, OAC, regra do EventBridge e, opcionalmente,
# uma policy anexada à role do GitHub). Não altera a EC2, o CloudFront, o Route 53 nem nenhum
# recurso existente. O registro DNS do origin NÃO é criado aqui: a Lambda o cria e o mantém conforme
# o estado da EC2 (IP real quando liga, IP sumidouro quando para; nunca é apagado). A mudança no CloudFront é feita por scripts/cloudfront-sob-demanda.sh (dry-run primeiro).
#
# Custo: Lambda (1 milhão de execuções/mês gratuitas), Function URL, EventBridge (eventos de
# serviços AWS são gratuitos) e logs com retenção curta: US$ 0.

locals {
  name             = "pastoreio-sob-demanda"
  lambda_bundle    = "${path.module}/lambda/dist/index.mjs"
  distribution_arn = "arn:aws:cloudfront::${var.aws_account_id}:distribution/${var.distribution_id}"
  instance_arn     = "arn:aws:ec2:${var.aws_region}:${var.aws_account_id}:instance/${var.instance_id}"
  zone_arn         = "arn:aws:route53:::hostedzone/${var.hosted_zone_id}"
  # ARN montado (e não lido do recurso) para a policy ser conhecida já no "plan" e poder ser auditada
  log_group_arn = "arn:aws:logs:${var.aws_region}:${var.aws_account_id}:log-group:/aws/lambda/${local.name}"
}

# ---------------------------------------------------------------------------
# Lambda
# ---------------------------------------------------------------------------
resource "terraform_data" "lambda_bundle_guard" {
  lifecycle {
    precondition {
      condition     = fileexists(local.lambda_bundle)
      error_message = "Bundle da Lambda não encontrado. Rode: npm run build:ondemand-lambda"
    }
  }
}

data "archive_file" "ondemand" {
  type        = "zip"
  source_file = local.lambda_bundle
  output_path = "${path.module}/lambda/dist/ondemand.zip"
  depends_on  = [terraform_data.lambda_bundle_guard]
}

resource "aws_cloudwatch_log_group" "ondemand" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 14
}

resource "aws_iam_role" "ondemand" {
  name = "${local.name}-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "ondemand" {
  name = "${local.name}-policy"
  role = aws_iam_role.ondemand.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${local.log_group_arn}:*"
      },
      {
        # DescribeInstances não aceita restrição por recurso
        Sid      = "DescribeInstance"
        Effect   = "Allow"
        Action   = ["ec2:DescribeInstances"]
        Resource = "*"
      },
      {
        # Só esta instância (a outra EC2 da conta, pe-descalco, fica de fora)
        Sid      = "StartOnlyThisInstance"
        Effect   = "Allow"
        Action   = ["ec2:StartInstances"]
        Resource = local.instance_arn
      },
      {
        Sid      = "ReadRecord"
        Effect   = "Allow"
        Action   = ["route53:ListResourceRecordSets"]
        Resource = local.zone_arn
      },
      {
        # Somente o registro A do origin, e somente UPSERT (a Lambda nunca apaga registros).
        # O valor da condição é minúsculo e SEM ponto final (exigência do Route 53).
        # O Null garante que a condição exista na requisição (ForAllValues sozinho passaria sem a chave).
        Sid      = "ChangeOnlyOriginRecord"
        Effect   = "Allow"
        Action   = ["route53:ChangeResourceRecordSets"]
        Resource = local.zone_arn
        Condition = {
          "ForAllValues:StringEquals" = {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames" = [var.origin_record_name]
            "route53:ChangeResourceRecordSetsRecordTypes"           = ["A"]
            "route53:ChangeResourceRecordSetsActions"               = ["UPSERT"]
          }
          "Null" = {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames" = "false"
            "route53:ChangeResourceRecordSetsRecordTypes"           = "false"
            "route53:ChangeResourceRecordSetsActions"               = "false"
          }
        }
      },
    ]
  })
}

resource "aws_lambda_function" "ondemand" {
  function_name    = local.name
  description      = "EC2 sob demanda: pagina acordando, ligar a EC2 e manter o DNS do origin"
  role             = aws_iam_role.ondemand.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.ondemand.output_path
  source_code_hash = data.archive_file.ondemand.output_base64sha256
  memory_size      = 128
  timeout          = 15

  environment {
    variables = {
      INSTANCE_ID    = var.instance_id
      HOSTED_ZONE_ID = var.hosted_zone_id
      RECORD_NAME    = var.origin_record_name
      RECORD_TTL     = tostring(var.record_ttl)
    }
  }

  depends_on = [aws_cloudwatch_log_group.ondemand, aws_iam_role_policy.ondemand]
}

# Function URL só aceita chamadas assinadas: na prática, apenas o CloudFront (OAC)
resource "aws_lambda_function_url" "ondemand" {
  function_name      = aws_lambda_function.ondemand.function_name
  authorization_type = "AWS_IAM"
}

resource "aws_cloudfront_origin_access_control" "ondemand" {
  name                              = local.name
  description                       = "CloudFront -> Lambda da EC2 sob demanda"
  origin_access_control_origin_type = "lambda"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# O CloudFront precisa das duas permissões para invocar a Function URL
resource "aws_lambda_permission" "cloudfront_function_url" {
  statement_id           = "AllowCloudFrontInvokeFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.ondemand.function_name
  principal              = "cloudfront.amazonaws.com"
  source_arn             = local.distribution_arn
  function_url_auth_type = "AWS_IAM"
}

resource "aws_lambda_permission" "cloudfront_invoke" {
  statement_id             = "AllowCloudFrontInvokeFunction"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.ondemand.function_name
  principal                = "cloudfront.amazonaws.com"
  source_arn               = local.distribution_arn
  invoked_via_function_url = true
}

# ---------------------------------------------------------------------------
# Mudança de estado da EC2 -> Lambda mantém o DNS do origin coerente
# ---------------------------------------------------------------------------
resource "aws_cloudwatch_event_rule" "ec2_state" {
  name        = "${local.name}-ec2-state"
  description = "Estado da EC2 do app: cria/remove o registro DNS do origin"
  event_pattern = jsonencode({
    source        = ["aws.ec2"]
    "detail-type" = ["EC2 Instance State-change Notification"]
    detail = {
      "instance-id" = [var.instance_id]
      state         = ["running", "stopping", "stopped", "shutting-down", "terminated"]
    }
  })
}

resource "aws_cloudwatch_event_target" "ec2_state" {
  rule = aws_cloudwatch_event_rule.ec2_state.name
  arn  = aws_lambda_function.ondemand.arn
}

resource "aws_lambda_permission" "events" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ondemand.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.ec2_state.arn
}
