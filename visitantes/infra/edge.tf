# ---------------------------------------------------------------------------
# Borda: ACM, S3, CloudFront e Route 53 (tarefa 2.3)
# ---------------------------------------------------------------------------
# Um único CloudFront em visitantes.skillia.click serve o portal (/*, do S3) e a API (/api/*, do
# API Gateway). O navegador fala com uma só origem: sem CORS e com cookie __Host- (Req. 1.1, 1.2, 1.5).
# Tudo em us-east-1, que é a região exigida pelo CloudFront para o certificado ACM.

# Zona pública que já existe na conta (também usada pelo Pastoreio). Só leitura: não é gerenciada aqui.
data "aws_route53_zone" "main" {
  name         = var.hosted_zone_name
  private_zone = false
}

# ---------------------------------------------------------------------------
# Certificado ACM validado por DNS (Req. 1.1)
# ---------------------------------------------------------------------------
# Certificado próprio do subdomínio, em vez do *.skillia.click que já existe: renovação e troca
# ficam independentes dos outros sistemas da conta.
resource "aws_acm_certificate" "web" {
  domain_name       = var.domain_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.web.domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  zone_id = data.aws_route53_zone.main.zone_id
  name    = each.value.name
  type    = each.value.type
  ttl     = 300
  records = [each.value.record]
  # O nome do CNAME de validação é fixo por domínio e conta; se ele já existir (certificado
  # recriado), o valor é o mesmo
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "web" {
  certificate_arn         = aws_acm_certificate.web.arn
  validation_record_fqdns = [for record in aws_route53_record.cert_validation : record.fqdn]
}

# ---------------------------------------------------------------------------
# S3 do Portal_Visitantes: privado, lido só pelo CloudFront via OAC (Req. 1.2, 16.4)
# ---------------------------------------------------------------------------
# Os arquivos são enviados pelo CI (tarefa 20.1), não por este Terraform.
resource "aws_s3_bucket" "web" {
  bucket = var.web_bucket_name
}

resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "web" {
  bucket = aws_s3_bucket.web.id
  rule {
    object_ownership = "BucketOwnerEnforced" # sem ACLs
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "web" {
  bucket = aws_s3_bucket.web.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256" # SSE-S3, sem custo de KMS
    }
  }
}

# Versionamento: permite voltar um deploy ruim do portal restaurando a versão anterior dos arquivos
resource "aws_s3_bucket_versioning" "web" {
  bucket = aws_s3_bucket.web.id
  versioning_configuration {
    status = "Enabled"
  }
}

# Sem isto, cada deploy deixaria versões antigas para sempre. 30 dias bastam para um rollback.
resource "aws_s3_bucket_lifecycle_configuration" "web" {
  bucket = aws_s3_bucket.web.id

  rule {
    id     = "limpar-versoes-antigas"
    status = "Enabled"
    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 30
    }

    expiration {
      expired_object_delete_marker = true
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.web]
}

resource "aws_cloudfront_origin_access_control" "web" {
  name                              = var.web_bucket_name
  description                       = "CloudFront ${var.domain_name} -> S3 do Portal_Visitantes"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_s3_bucket_policy" "web" {
  bucket = aws_s3_bucket.web.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # Só esta distribuição lê, e só GetObject (sem ListBucket: arquivo inexistente responde 403)
        Sid       = "CloudFrontReadOnly"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.web.arn}/*"
        Condition = {
          StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.web.arn }
        }
      },
      {
        # Req. 16.4: nada de acesso ao bucket sem TLS, nem pelo CI
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.web.arn, "${aws_s3_bucket.web.arn}/*"]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      },
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.web]
}

# ---------------------------------------------------------------------------
# CloudFront
# ---------------------------------------------------------------------------

resource "aws_cloudfront_function" "spa_fallback" {
  name    = "${local.name}-spa-fallback"
  runtime = "cloudfront-js-2.0"
  comment = "Rotas da SPA sem extensao viram /index.html; /api/* nunca"
  publish = true
  code    = file("${path.module}/functions/spa-fallback.js")
}

# Políticas gerenciadas pela AWS (só leitura)
data "aws_cloudfront_cache_policy" "caching_optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "caching_disabled" {
  name = "Managed-CachingDisabled"
}

# Repassa à API todos os cabeçalhos do navegador (Cookie, Origin, Content-Type), a query string e
# os cookies, menos o Host: o API Gateway precisa receber o próprio host
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_response_headers_policy" "security" {
  name    = "${local.name}-security-headers"
  comment = "HSTS, CSP, X-Frame-Options e Referrer-Policy do Sistema_Visitantes"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000 # 2 anos
      include_subdomains         = true
      preload                    = false
      override                   = true
    }

    # Pedido do design: default-src, connect-src e img-src. As outras diretivas só restringem mais
    # (a SPA não usa plugins, <base>, formulários para outro site nem iframes).
    content_security_policy {
      content_security_policy = join("; ", [
        "default-src 'self'",
        "connect-src 'self'",
        "img-src 'self' data:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ])
      override = true
    }

    frame_options {
      frame_option = "DENY"
      override     = true
    }

    referrer_policy {
      referrer_policy = "same-origin"
      override        = true
    }

    content_type_options {
      override = true # X-Content-Type-Options: nosniff
    }
  }
}

locals {
  web_origin_id = "s3-web"
  api_origin_id = "api-gateway"
}

resource "aws_cloudfront_distribution" "web" {
  enabled             = true
  comment             = "Sistema_Visitantes (${var.domain_name})"
  aliases             = [var.domain_name]
  default_root_object = "index.html"
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  # Os usuários estão no Brasil: só a PriceClass_All usa os pontos de presença da América do Sul.
  # As duas distribuições que já existem na conta usam a mesma classe.
  price_class = "PriceClass_All"

  origin {
    origin_id                = local.web_origin_id
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  origin {
    origin_id   = local.api_origin_id
    domain_name = trimprefix(aws_apigatewayv2_api.api.api_endpoint, "https://")

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 30 # a Lambda tem 29 s e o API Gateway corta em 30 s
    }

    # Segredo conferido pelo originGuard da Lambda (Req. 1.5). Se o navegador mandar um cabeçalho
    # com o mesmo nome, o CloudFront substitui pelo valor daqui.
    custom_header {
      name  = "X-Origin-Verify"
      value = random_password.origin_verify.result
    }
  }

  # Portal: arquivos estáticos do S3, com fallback da SPA
  default_cache_behavior {
    target_origin_id           = local.web_origin_id
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.caching_optimized.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa_fallback.arn
    }
  }

  # API: sem cache, todos os métodos, sem a Function de fallback (404 da API continua 404)
  ordered_cache_behavior {
    path_pattern               = "/api/*"
    target_origin_id           = local.api_origin_id
    viewer_protocol_policy     = "https-only" # um POST redirecionado perderia o corpo
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = false # sem efeito com CachingDisabled
    cache_policy_id            = data.aws_cloudfront_cache_policy.caching_disabled.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.web.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# ---------------------------------------------------------------------------
# Route 53: visitantes.skillia.click -> CloudFront (IPv4 e IPv6)
# ---------------------------------------------------------------------------
resource "aws_route53_record" "web" {
  for_each = toset(["A", "AAAA"])

  zone_id = data.aws_route53_zone.main.zone_id
  name    = var.domain_name
  type    = each.key

  alias {
    name                   = aws_cloudfront_distribution.web.domain_name
    zone_id                = aws_cloudfront_distribution.web.hosted_zone_id
    evaluate_target_health = false
  }
}
