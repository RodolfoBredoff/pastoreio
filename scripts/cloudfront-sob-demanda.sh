#!/usr/bin/env bash
# =============================================================================
# cloudfront-sob-demanda.sh
#
# Prepara a distribuição CloudFront EXISTENTE (pg.skillia.click) para a EC2 sob demanda.
# Ver docs/SOB_DEMANDA.md. Faz três alterações, e nenhuma outra:
#
#   1. Origin da EC2: troca o domínio (hoje o DNS público da instância, que muda a cada boot) por um
#      nome estável (pg-origin.skillia.click) mantido pela Lambda, e encurta o tempo de espera
#      de conexão (3 s, 2 tentativas) para falhar rápido quando a EC2 estiver desligada.
#   2. Novo origin (Lambda) + roteamento /__pg/* (página "acordando", ligar, estado). O plano
#      gratuito aceita 5 roteamentos NO TOTAL, contando o padrão; como já eram 5, o /login (idêntico
#      ao padrão, portanto sem efeito) é removido para dar a vaga. Só se comprovadamente idêntico.
#   3. Páginas de erro personalizadas para 502, 503 e 504: devolvem /__pg/waking com status 503,
#      sem cache (assim que a EC2 volta, o acesso normal reaparece na hora).
#
# Estágios:
#   apply    aplica as três alterações
#   restore  volta a configuração de um backup (--backup <arquivo>), desfazendo tudo
#
# Padrão é DRY-RUN (mostra o diff). Para alterar a distribuição, passe --apply.
# Sempre grava o backup da configuração atual em ~/.pastoreio/cloudfront-backups/.
#
# Uso:
#   ./scripts/cloudfront-sob-demanda.sh --stage apply \
#     --lambda-domain "$(terraform -chdir=aws/terraform-sob-demanda output -raw lambda_origin_domain)" \
#     --lambda-oac-id "$(terraform -chdir=aws/terraform-sob-demanda output -raw lambda_oac_id)"
#   ... --apply
#   ./scripts/cloudfront-sob-demanda.sh --stage restore --backup ~/.pastoreio/cloudfront-backups/<arquivo>.json --apply
# =============================================================================
set -euo pipefail
PROFILE="pastoreio"
DISTRIBUTION_ID="E18FIBR7JAH4S0"
EC2_ORIGIN_ID="ec2-54-221-101-63.compute-1.amazonaws.com"   # Id do origin da EC2 (o Id não muda; só o domínio)
STABLE_ORIGIN_DOMAIN="pg-origin.skillia.click"
LAMBDA_ORIGIN_ID="lambda-sob-demanda"
LAMBDA_DOMAIN=""
LAMBDA_OAC_ID=""
WAKING_PATH="/__pg/waking"
ROUTE_PATTERN="/__pg/*"
STAGE=""
BACKUP_FILE=""
APPLY=false
BACKUP_DIR="${HOME}/.pastoreio/cloudfront-backups"
# Políticas gerenciadas da AWS
CACHING_DISABLED="4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
ALL_VIEWER_EXCEPT_HOST="b689b0a8-53d0-40ab-baf2-68738e2966ac"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)           PROFILE="$2"; shift 2 ;;
    --distribution-id)   DISTRIBUTION_ID="$2"; shift 2 ;;
    --ec2-origin-id)     EC2_ORIGIN_ID="$2"; shift 2 ;;
    --origin-domain)     STABLE_ORIGIN_DOMAIN="$2"; shift 2 ;;
    --lambda-domain)     LAMBDA_DOMAIN="$2"; shift 2 ;;
    --lambda-oac-id)     LAMBDA_OAC_ID="$2"; shift 2 ;;
    --stage)             STAGE="$2"; shift 2 ;;
    --backup)            BACKUP_FILE="$2"; shift 2 ;;
    --apply)             APPLY=true; shift ;;
    -h|--help)           sed -n '2,36p' "$0"; exit 0 ;;
    *) echo "Argumento desconhecido: $1" >&2; exit 1 ;;
  esac
done
case "$STAGE" in apply|restore) ;; *) echo "Informe --stage apply | restore" >&2; exit 1 ;; esac
if [[ "$STAGE" == "apply" && ( -z "$LAMBDA_DOMAIN" || -z "$LAMBDA_OAC_ID" ) ]]; then
  echo "Informe --lambda-domain e --lambda-oac-id (saídas do Terraform)" >&2; exit 1
fi
if [[ "$STAGE" == "restore" && ! -f "$BACKUP_FILE" ]]; then
  echo "Informe --backup <arquivo existente>" >&2; exit 1
fi
command -v jq >/dev/null || { echo "jq não encontrado" >&2; exit 1; }
aws_() { aws --profile "$PROFILE" "$@"; }

# Trava: confirma que está na conta certa (o [default] do ~/.aws aponta para outra conta)
ACCOUNT=$(aws_ sts get-caller-identity --query Account --output text)
[[ "$ACCOUNT" == "697697503238" ]] || { echo "Conta $ACCOUNT inesperada (esperado 697697503238). Abortando." >&2; exit 1; }

RESPONSE=$(aws_ cloudfront get-distribution-config --id "$DISTRIBUTION_ID" --output json)
ETAG=$(echo "$RESPONSE" | jq -r '.ETag')
CURRENT=$(echo "$RESPONSE" | jq '.DistributionConfig')

mkdir -p "$BACKUP_DIR"
BACKUP_OUT="$BACKUP_DIR/${DISTRIBUTION_ID}-sob-demanda-$(date +%Y%m%d-%H%M%S).json"
echo "$CURRENT" > "$BACKUP_OUT"
echo "Backup da configuração atual: $BACKUP_OUT"

if [[ "$STAGE" == "restore" ]]; then
  NEW="$(jq '.' "$BACKUP_FILE")"
else
  # Falha cedo se algo essencial não estiver como esperado
  echo "$CURRENT" | jq -e --arg id "$EC2_ORIGIN_ID" '.Origins.Items | map(.Id) | index($id) != null' >/dev/null \
    || { echo "Origin '$EC2_ORIGIN_ID' não encontrado na distribuição" >&2; exit 1; }
  if echo "$CURRENT" | jq -e --arg p "$ROUTE_PATTERN" '(.CacheBehaviors.Items // []) | map(.PathPattern) | index($p) != null' >/dev/null; then
    echo "Roteamento $ROUTE_PATTERN já existe. Nada a fazer (use --stage restore para desfazer)."; exit 0
  fi
  # O plano gratuito aceita no máximo 5 roteamentos NO TOTAL, contando o roteamento padrão
  # ("More than 5 cache behaviors" é recusado pela API). Hoje: 4 específicos + o padrão = 5.
  # O /login é idêntico ao padrão (mesma origem e mesmas políticas): é um no-op e pode ser
  # removido sem mudar nenhum comportamento. Só é removido se for COMPROVADAMENTE idêntico.
  SPECIFIC=$(echo "$CURRENT" | jq '(.CacheBehaviors.Quantity // 0)')
  LOGIN_STATE=$(echo "$CURRENT" | jq -r '
    (.DefaultCacheBehavior) as $d
    | ((.CacheBehaviors.Items // []) | map(select(.PathPattern == "/login")) | .[0]) as $l
    | if $l == null then "absent"
      elif ($l | del(.PathPattern)) == $d then "identical"
      else "different" end')
  DROP_LOGIN=false
  AFTER=$(( SPECIFIC + 1 + 1 ))          # específicos + o novo + o padrão
  if [[ "$LOGIN_STATE" == "identical" ]]; then
    DROP_LOGIN=true; AFTER=$(( SPECIFIC - 1 + 1 + 1 ))
    echo "Roteamento /login é idêntico ao padrão: será removido (sem mudança de comportamento) para liberar a vaga."
  fi
  if (( AFTER > 5 )); then
    echo "O plano gratuito aceita no máximo 5 roteamentos (contando o padrão). Ficariam $AFTER. Abortando." >&2
    echo "(/login: $LOGIN_STATE; só é removido automaticamente se for idêntico ao padrão)" >&2
    exit 1
  fi
  EXISTING_ERRORS=$(echo "$CURRENT" | jq '(.CustomErrorResponses.Quantity // 0)')
  if (( EXISTING_ERRORS > 0 )); then
    echo "Já existem páginas de erro personalizadas ($EXISTING_ERRORS). Revise manualmente antes de continuar." >&2; exit 1
  fi

  NEW=$(echo "$CURRENT" | jq \
    --arg ec2 "$EC2_ORIGIN_ID" --arg stable "$STABLE_ORIGIN_DOMAIN" \
    --arg lid "$LAMBDA_ORIGIN_ID" --arg ldomain "$LAMBDA_DOMAIN" --arg loac "$LAMBDA_OAC_ID" \
    --arg pattern "$ROUTE_PATTERN" --arg waking "$WAKING_PATH" --argjson drop_login "$DROP_LOGIN" \
    --arg cd "$CACHING_DISABLED" --arg orp "$ALL_VIEWER_EXCEPT_HOST" '
    # 1) origin da EC2: nome estável e falha rápida
    .Origins.Items |= map(
      if .Id == $ec2 then .DomainName = $stable | .ConnectionTimeout = 3 | .ConnectionAttempts = 2 else . end)
    # 2) origin da Lambda (OAC) + roteamento
    | .Origins.Items += [{
        Id: $lid, DomainName: $ldomain, OriginPath: "",
        CustomHeaders: {Quantity: 0},
        CustomOriginConfig: {HTTPPort: 80, HTTPSPort: 443, OriginProtocolPolicy: "https-only",
          OriginSslProtocols: {Quantity: 1, Items: ["TLSv1.2"]}, OriginReadTimeout: 30, OriginKeepaliveTimeout: 5},
        ConnectionAttempts: 3, ConnectionTimeout: 10, OriginShield: {Enabled: false}, OriginAccessControlId: $loac }]
    | .Origins.Quantity = (.Origins.Items | length)
    | .CacheBehaviors.Items = (((.CacheBehaviors.Items // []) | if $drop_login then map(select(.PathPattern != "/login")) else . end) + [{
        PathPattern: $pattern, TargetOriginId: $lid, ViewerProtocolPolicy: "redirect-to-https",
        AllowedMethods: {Quantity: 7, Items: ["HEAD","DELETE","POST","GET","OPTIONS","PUT","PATCH"], CachedMethods: {Quantity: 2, Items: ["HEAD","GET"]}},
        SmoothStreaming: false, Compress: true, LambdaFunctionAssociations: {Quantity: 0}, FunctionAssociations: {Quantity: 0},
        FieldLevelEncryptionId: "", CachePolicyId: $cd, OriginRequestPolicyId: $orp }])
    | .CacheBehaviors.Quantity = (.CacheBehaviors.Items | length)
    # 3) paginas de erro: 502/503/504 -> pagina "acordando" (status 503, sem cache)
    | .CustomErrorResponses = {Quantity: 3, Items: [
        {ErrorCode: 502, ResponsePagePath: $waking, ResponseCode: "503", ErrorCachingMinTTL: 0},
        {ErrorCode: 503, ResponsePagePath: $waking, ResponseCode: "503", ErrorCachingMinTTL: 0},
        {ErrorCode: 504, ResponsePagePath: $waking, ResponseCode: "503", ErrorCachingMinTTL: 0}]}
  ')
fi

echo
echo "================= DIFERENÇAS (atual -> novo) ================="
diff <(echo "$CURRENT" | jq -S .) <(echo "$NEW" | jq -S .) || true
echo "==============================================================="
echo
if [[ "$APPLY" != "true" ]]; then
  echo "DRY-RUN: nada foi alterado. Para aplicar, rode novamente com --apply."
  exit 0
fi

aws_ cloudfront update-distribution --id "$DISTRIBUTION_ID" --if-match "$ETAG" --distribution-config "$NEW" --output json >/dev/null
echo "Distribuição atualizada. A propagação pode levar alguns minutos (Status: InProgress -> Deployed)."
echo "Acompanhar: aws --profile $PROFILE cloudfront get-distribution --id $DISTRIBUTION_ID --query Distribution.Status --output text"
echo "Para desfazer: $0 --stage restore --backup $BACKUP_OUT --apply"
