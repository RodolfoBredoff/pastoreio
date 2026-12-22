# ---------------------------------------------------------------------------
# Role de deploy do GitHub Actions via OIDC (tarefa 2.4)
# ---------------------------------------------------------------------------
# Usada pelo workflow .github/workflows/visitantes.yml (tarefa 20.1), só no push para o main.
# Pode apenas:
#   - sincronizar os arquivos do portal no bucket (aws s3 sync --delete);
#   - criar e acompanhar invalidações da distribuição (aws cloudfront create-invalidation / wait);
#   - publicar o código da Lambda e esperar a atualização (aws lambda update-function-code / wait).
# Não tem acesso ao DSQL, ao SSM, ao SES, ao IAM nem à configuração dos recursos.
# As migrations do CI usam outra role, só com dsql:DbConnectAdmin no cluster (iam-migrate.tf,
# tarefa 20.1).

# O provider OIDC do GitHub já existe na conta e é gerenciado pelo Terraform do Pastoreio
# (aws/terraform/main.tf, aws_iam_openid_connect_provider.github). Aqui ele só é lido.
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

locals {
  # Claim sub padrão do GitHub para um job disparado por push no branch (o repositório usa o
  # template padrão: GET /repos/<repo>/actions/oidc/customization/sub -> use_default=true).
  # Um job com "environment:" ou disparado por pull_request recebe outro sub e não assume a role.
  github_deploy_sub = "repo:${var.github_repository}:ref:refs/heads/${var.github_deploy_branch}"

  # ARNs montados pelos nomes, como em main.tf, para a policy aparecer inteira no plan. O ARN da
  # distribuição só existe depois de criada e vem do recurso.
  web_bucket_arn      = "arn:aws:s3:::${var.web_bucket_name}"
  lambda_function_arn = "arn:aws:lambda:${var.aws_region}:${var.aws_account_id}:function:${local.lambda_name}"
}

resource "aws_iam_role" "github_deploy" {
  name                 = "${local.name}-github-deploy-role"
  description          = "Deploy do Sistema_Visitantes pelo GitHub Actions (${var.github_repository}, ${var.github_deploy_branch})"
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "GitHubActionsDeployBranch"
      Effect    = "Allow"
      Principal = { Federated = data.aws_iam_openid_connect_provider.github.arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        # StringEquals nos dois: sem curinga de repositório, branch ou evento
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub" = local.github_deploy_sub
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "github_deploy" {
  name = "${local.name}-github-deploy-policy"
  role = aws_iam_role.github_deploy.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # aws s3 sync lista o bucket para comparar e apagar o que saiu do build
        Sid      = "ListWebBucket"
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = local.web_bucket_arn
      },
      {
        # Sem ACL (o bucket usa BucketOwnerEnforced) e sem KMS (SSE-S3)
        Sid      = "SyncWebObjects"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${local.web_bucket_arn}/*"
      },
      {
        # GetInvalidation para "aws cloudfront wait invalidation-completed" antes do smoke test
        Sid      = "InvalidateCdn"
        Effect   = "Allow"
        Action   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
        Resource = aws_cloudfront_distribution.web.arn
      },
      {
        # GetFunction e GetFunctionConfiguration para "aws lambda wait function-updated(-v2)".
        # Sem UpdateFunctionConfiguration: runtime, variáveis e role continuam no Terraform.
        Sid      = "UpdateLambdaCode"
        Effect   = "Allow"
        Action   = ["lambda:UpdateFunctionCode", "lambda:GetFunction", "lambda:GetFunctionConfiguration"]
        Resource = local.lambda_function_arn
      },
    ]
  })
}
