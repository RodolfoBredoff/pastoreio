# Bucket do export da v1 (Ferramenta_Migração, tarefas 21.1 e 21.5).
#
# Recebe um único tipo de arquivo: s3://<bucket>/migracao/visitantes-v1-<data>.json, enviado pela
# EC2 do Pastoreio (migration/src/export-v1.sh) e baixado pelo Operador para rodar run.ts. O arquivo
# tem dados pessoais (nomes, telefones, e-mails), por isso:
#   - privado: Block Public Access completo, sem ACLs, sem acesso do CloudFront;
#   - criptografado: SSE-S3 por padrão, e a policy recusa PutObject sem o cabeçalho de SSE e
#     qualquer acesso sem TLS;
#   - temporário: sem versionamento e com expiração automática (7 dias por padrão). O passo 21.5
#     ainda apaga o export à mão depois de validar a migração; a expiração cobre o esquecimento.
#
# Acesso: a role da EC2 (pequenos-grupos-ec2-role, gerenciada no console) já tem s3:* em * pela
# policy inline automation-pequenos-grupos, então nada é anexado a ela aqui. Se essa policy for
# restringida um dia, o export precisa só de s3:PutObject em "<bucket arn>/migracao/*".
# Não altera nenhum recurso do Pastoreio.

variable "migration_export_bucket_name" {
  description = "Bucket privado e temporário do export da v1 (tarefa 21.1)"
  type        = string
  default     = "pastoreio-visitantes-migracao"
}

variable "migration_export_retention_days" {
  description = "Dias até o S3 apagar sozinho um export da v1"
  type        = number
  default     = 7
  validation {
    condition     = var.migration_export_retention_days >= 1 && var.migration_export_retention_days <= 30
    error_message = "Use de 1 a 30 dias: o export tem dados pessoais e só serve para a migração."
  }
}

resource "aws_s3_bucket" "migration_export" {
  bucket = var.migration_export_bucket_name
  tags   = { Component = "migration" }
}

resource "aws_s3_bucket_public_access_block" "migration_export" {
  bucket                  = aws_s3_bucket.migration_export.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "migration_export" {
  bucket = aws_s3_bucket.migration_export.id
  rule {
    object_ownership = "BucketOwnerEnforced" # sem ACLs
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "migration_export" {
  bucket = aws_s3_bucket.migration_export.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256" # SSE-S3, o mesmo dos backups do Pastoreio; sem custo de KMS
    }
  }
}

# Sem versionamento: apagar (à mão ou pela expiração) remove o dado de vez.
resource "aws_s3_bucket_lifecycle_configuration" "migration_export" {
  bucket = aws_s3_bucket.migration_export.id
  rule {
    id     = "expirar-export-v1"
    status = "Enabled"
    filter {}
    expiration {
      days = var.migration_export_retention_days
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

resource "aws_s3_bucket_policy" "migration_export" {
  bucket = aws_s3_bucket.migration_export.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.migration_export.arn, "${aws_s3_bucket.migration_export.arn}/*"]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      },
      {
        # export-v1.sh sempre envia --server-side-encryption; um envio sem ele é engano
        Sid       = "DenyPutWithoutSSE"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.migration_export.arn}/*"
        Condition = {
          Null = { "s3:x-amz-server-side-encryption" = "true" }
        }
      },
    ]
  })
  depends_on = [aws_s3_bucket_public_access_block.migration_export]
}

output "migration_export_bucket" {
  description = "Bucket do export da v1: export-v1.sh --bucket <este nome>"
  value       = aws_s3_bucket.migration_export.bucket
}
