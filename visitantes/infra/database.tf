# ---------------------------------------------------------------------------
# Aurora DSQL: um cluster de região única (us-east-1)
# ---------------------------------------------------------------------------
# Criptografia em repouso com chave da AWS (padrão, sem custo) e TLS obrigatório nas conexões (Req. 16.4).
# A Lambda entra com o papel de banco app_user, ligado à role IAM por "AWS IAM GRANT" nas migrations
# (tarefa 2.2). O papel admin fica só para migrations, create-org e Ferramenta_Migração.
resource "aws_dsql_cluster" "main" {
  # Proteção contra exclusão na AWS; force_destroy fica no padrão (false)
  deletion_protection_enabled = true

  tags = {
    Name = local.name
  }

  # Segunda trava, no Terraform: um "destroy" ou uma troca que recrie o cluster falha no plan
  lifecycle {
    prevent_destroy = true
  }
}

# ---------------------------------------------------------------------------
# AWS Backup: backup completo diário, guardado por 35 dias (Req. 16.5)
# ---------------------------------------------------------------------------
# O opt-in do tipo de recurso DSQL no AWS Backup já está ligado nesta conta/região
# (aws backup describe-region-settings). Ele é uma configuração da conta inteira e por isso não é
# gerenciado aqui.

resource "aws_backup_vault" "main" {
  name = local.name
  # Sem kms_key_arn: usa a chave gerenciada aws/backup (sem custo fixo)
}

resource "aws_iam_role" "backup" {
  name        = "${local.name}-backup-role"
  description = "AWS Backup: backup e restauração do cluster DSQL do Sistema_Visitantes"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "backup.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

# As policies gerenciadas já incluem as ações dsql:StartBackupJob/StartRestoreJob e afins
resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_iam_role_policy_attachment" "restore" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores"
}

resource "aws_backup_plan" "daily" {
  name = "${local.name}-daily"

  rule {
    rule_name                    = "diario-${var.backup_retention_days}-dias"
    target_vault_name            = aws_backup_vault.main.name
    schedule                     = var.backup_schedule
    schedule_expression_timezone = "America/Sao_Paulo"
    start_window                 = 60
    completion_window            = 240

    lifecycle {
      delete_after = var.backup_retention_days
    }
  }
}

resource "aws_backup_selection" "dsql" {
  name         = "${local.name}-dsql"
  plan_id      = aws_backup_plan.daily.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [aws_dsql_cluster.main.arn]

  depends_on = [
    aws_iam_role_policy_attachment.backup,
    aws_iam_role_policy_attachment.restore,
  ]
}
