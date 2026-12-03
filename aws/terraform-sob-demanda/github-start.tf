# Permite que o deploy (GitHub Actions) LIGUE a EC2 antes de publicar, já que ela fica desligada
# quando ninguém usa. Anexa uma policy nova à role existente, sem editar nenhuma policy atual.
# Para não aplicar: -var grant_github_start_permission=false

resource "aws_iam_policy" "github_start_ec2" {
  count       = var.grant_github_start_permission ? 1 : 0
  name        = "pastoreio-github-start-ec2"
  description = "Deploy: ligar a EC2 do app (somente esta instancia) antes de publicar"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid      = "StartAppInstance"
      Effect   = "Allow"
      Action   = ["ec2:StartInstances"]
      Resource = local.instance_arn
    }]
  })
}

resource "aws_iam_role_policy_attachment" "github_start_ec2" {
  count      = var.grant_github_start_permission ? 1 : 0
  role       = var.github_role_name
  policy_arn = aws_iam_policy.github_start_ec2[0].arn
}
