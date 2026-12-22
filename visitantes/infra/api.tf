# ---------------------------------------------------------------------------
# API_Visitantes: Lambda, logs e API Gateway HTTP API (tarefa 2.3)
# ---------------------------------------------------------------------------
# Caminho de uma chamada: CloudFront (/api/*, com X-Origin-Verify) -> API Gateway (ANY /api/{proxy+},
# payload 2.0) -> Lambda visitantes-api. A Lambda não fica em VPC e não depende da EC2 do Pastoreio
# (Req. 1.3). A role de execução está em iam-lambda.tf (tarefa 2.1).

# ---------------------------------------------------------------------------
# Pacote provisório da Lambda
# ---------------------------------------------------------------------------
# O Terraform cria a função, mas quem publica o código é o CI (tarefa 20.1), com
# "aws lambda update-function-code". Por isso:
#   - a primeira criação usa este pacote mínimo, gerado aqui mesmo (não depende de build nem de
#     arquivo no repositório). Ele responde 503 a qualquer chamada e não lê nada;
#   - a função ignora mudanças em filename e source_code_hash. Sem isso, todo plan depois de um
#     deploy do CI tentaria voltar a função para este pacote provisório.
# O resto da configuração (runtime, memória, timeout, variáveis, handler) continua no Terraform.
# O zip do CI precisa ter handler.mjs na raiz, exportando "handler" (saída de npm run build da api).
data "archive_file" "lambda_placeholder" {
  type        = "zip"
  output_path = "${path.module}/.build/lambda-placeholder.zip"

  source {
    filename = "handler.mjs"
    content  = <<-EOT
      // Pacote provisório criado por visitantes/infra/api.tf. O código real vem do CI (tarefa 20.1).
      export const handler = async () => ({
        statusCode: 503,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        body: JSON.stringify({ error: 'Serviço em implantação.' }),
      });
    EOT
  }
}

# Criado antes da função para ter retenção desde o primeiro log. A role só pode escrever nele
# (iam-lambda.tf), não criar outro.
resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.lambda_name}"
  retention_in_days = var.lambda_log_retention_days
}

resource "aws_lambda_function" "api" {
  function_name = local.lambda_name
  description   = "API_Visitantes (${var.domain_name})"
  role          = aws_iam_role.lambda_api.arn
  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "handler.handler"
  memory_size   = 512
  timeout       = 29 # abaixo dos 30 s do API Gateway

  filename         = data.archive_file.lambda_placeholder.output_path
  source_code_hash = data.archive_file.lambda_placeholder.output_base64sha256

  # Só nomes e endereços. Os segredos ficam no SSM e a Lambda lê com ssm:GetParameter (Req. 16.7).
  environment {
    variables = {
      DSQL_ENDPOINT              = local.dsql_endpoint
      ORIGIN_VERIFY_SECRET_PARAM = aws_ssm_parameter.origin_verify_secret.name
      SESSION_PEPPER_PARAM       = aws_ssm_parameter.session_pepper.name
      ALLOWED_ORIGIN             = local.allowed_origin
      # O mesmo endereço que a condição ses:FromAddress da role aceita
      SES_FROM_ADDRESS = var.ses_from_address
    }
  }

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }

  depends_on = [aws_cloudwatch_log_group.api, aws_iam_role_policy.lambda_api]
}

# ---------------------------------------------------------------------------
# API Gateway HTTP API
# ---------------------------------------------------------------------------
# O endpoint execute-api continua ligado porque é a origem do CloudFront. Uma chamada direta a ele,
# sem o X-Origin-Verify, recebe 403 do originGuard (smoke test da tarefa 20.3). Sem CORS: o portal
# e a API estão na mesma origem.
resource "aws_apigatewayv2_api" "api" {
  name          = local.lambda_name
  description   = "API_Visitantes, chamada pelo CloudFront de ${var.domain_name}"
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "lambda" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_method     = "POST"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 30000
}

# Uma rota só: o roteamento fino é feito dentro da Lambda (router.ts). Fora de /api/* o API Gateway
# responde 404 sem chamar a Lambda.
resource "aws_apigatewayv2_route" "api" {
  api_id    = aws_apigatewayv2_api.api.id
  route_key = "ANY /api/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.lambda.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true

  # Limite do estágio: segura abuso e custo antes de chegar na Lambda
  default_route_settings {
    throttling_rate_limit  = var.api_throttling_rate_limit
    throttling_burst_limit = var.api_throttling_burst_limit
  }
}

# Só esta API, só pelas rotas /api/*, pode invocar a função
resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowApiGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*/api/*"
}
