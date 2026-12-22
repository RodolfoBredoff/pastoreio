# ---------------------------------------------------------------------------
# Role das migrations do GitHub Actions via OIDC (tarefa 20.1)
# ---------------------------------------------------------------------------
# Usada só pelo job "migrate" de .github/workflows/visitantes.yml, no push para o main, antes do
# deploy. Pode apenas conectar ao cluster DSQL como admin (dsql:DbConnectAdmin), que é o que
# `npm run db:migrate -w @visitantes/api` precisa para criar tabelas, papéis e GRANTs.
#
# Fica separada da role de deploy (iam-deploy.tf) por menor privilégio: o acesso de admin ao banco
# existe só no job das migrations, e os passos que publicam a Lambda e o portal nunca recebem essa
# credencial. Do mesmo jeito, o job das migrations não pode mexer no S3, no CloudFront nem na Lambda.
#
# Mesma confiança da role de deploy: só jobs de var.github_repository no branch
# var.github_deploy_branch (claim sub padrão, sem "environment:"). O provider OIDC é o
# data.aws_iam_openid_connect_provider.github de iam-deploy.tf.

resource "aws_iam_role" "github_migrate" {
  name                 = "${local.name}-github-migrate-role"
  description          = "Migrations do DSQL pelo GitHub Actions (${var.github_repository}, ${var.github_deploy_branch})"
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "GitHubActionsMigrateBranch"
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

resource "aws_iam_role_policy" "github_migrate" {
  name = "${local.name}-github-migrate-policy"
  role = aws_iam_role.github_migrate.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      # O token de autenticação do DSQL é assinado localmente pelo @aws-sdk/dsql-signer; a
      # autorização acontece na conexão, contra esta ação. Nenhuma outra API da AWS é chamada.
      Sid      = "DsqlConnectAdmin"
      Effect   = "Allow"
      Action   = ["dsql:DbConnectAdmin"]
      Resource = aws_dsql_cluster.main.arn
    }]
  })
}
