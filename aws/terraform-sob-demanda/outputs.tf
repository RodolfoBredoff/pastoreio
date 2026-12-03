output "lambda_origin_domain" {
  description = "Usar em scripts/cloudfront-sob-demanda.sh --lambda-domain"
  value       = trimsuffix(trimprefix(aws_lambda_function_url.ondemand.function_url, "https://"), "/")
}

output "lambda_oac_id" {
  description = "Usar em scripts/cloudfront-sob-demanda.sh --lambda-oac-id"
  value       = aws_cloudfront_origin_access_control.ondemand.id
}

output "origin_record_name" {
  value = var.origin_record_name
}

output "lambda_name" {
  value = aws_lambda_function.ondemand.function_name
}
