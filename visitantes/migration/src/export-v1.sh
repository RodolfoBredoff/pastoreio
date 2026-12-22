#!/usr/bin/env bash
# =============================================================================
# export-v1.sh  (Ferramenta_Migração, tarefa 21.1, Req. 14.8)
#
# Roda NA EC2 do Pastoreio, via SSM. Lê os dados da v1 do módulo Visitantes numa transação
# REPEATABLE READ READ ONLY (export-v1.sql), grava o JSON num arquivo temporário privado,
# envia ao S3 com criptografia (SSE) e apaga o arquivo local. Não altera o banco do Pastoreio.
#
#   - Banco: psql dentro do container do Postgres (o Postgres não publica porta no host), com o
#     usuário e o banco do próprio container ($POSTGRES_USER/$POSTGRES_DB), pelo socket local.
#     O script não lê o .env nem a senha, e não imprime string de conexão.
#   - Arquivo: mktemp com umask 077 em $TMPDIR (padrão /tmp, que no Amazon Linux 2023 fica em
#     memória). Apagado ao final, com sucesso ou erro (trap EXIT, também em INT/TERM/HUP).
#   - Conferência antes do envio: JSON válido, schemaVersion 1, transação somente leitura e
#     contagens iguais aos tamanhos das listas.
#   - Envio: aws s3api put-object com --server-side-encryption, --checksum-sha256 (o S3 recusa o
#     arquivo se chegar diferente) e --expected-bucket-owner (só aceita bucket da própria conta).
#   - Saída (stdout): uma linha JSON com uri, bytes, sha256 e sse. Mensagens de progresso no stderr.
#     Nenhum dado pessoal é impresso.
#
# Uso (na EC2, como root):
#   bash export-v1.sh --bucket <bucket> [--prefix migracao] [--region us-east-1]
#                     [--container pequenos-grupos-postgres] [--sse AES256|aws:kms]
#                     [--sql <arquivo>]
#   O bucket também pode vir de EXPORT_BUCKET. Destino: s3://<bucket>/<prefix>/visitantes-v1-<AAAAMMDDTHHMMSSZ>.json
#
# Pré-requisitos na EC2: docker (container rodando), aws (CLI v2, role da instância com
# s3:PutObject no destino), python3 e o arquivo export-v1.sql ao lado deste script.
#
# Invocação pela sua máquina (tarefa 21.5; detalhes e conferência em visitantes/migration/README.md).
# A EC2 baixa este script e o SQL do commit de origin/main para um diretório temporário,
# sem alterar o checkout do app:
#
#   export AWS_PROFILE=pastoreio AWS_REGION=us-east-1
#   INSTANCE_ID=i-0e4a3b4da24b60aa2
#   BUCKET=$(terraform -chdir=visitantes/infra output -raw migration_export_bucket)
#   CMD_ID=$(aws ssm send-command \
#     --instance-ids "$INSTANCE_ID" \
#     --document-name AWS-RunShellScript \
#     --comment "visitantes: export v1 somente leitura" \
#     --timeout-seconds 600 \
#     --parameters "commands=[
#       'set -euo pipefail',
#       'export HOME=/root',
#       'cd /opt/pequenos-grupos',
#       'git -c safe.directory=/opt/pequenos-grupos fetch --quiet origin main',
#       'git -c safe.directory=/opt/pequenos-grupos rev-parse origin/main',
#       'rm -rf /tmp/visitantes-export-v1 && mkdir -m 700 /tmp/visitantes-export-v1',
#       'git -c safe.directory=/opt/pequenos-grupos archive origin/main visitantes/migration/src/export-v1.sh visitantes/migration/src/export-v1.sql | tar -x -C /tmp/visitantes-export-v1',
#       'bash /tmp/visitantes-export-v1/visitantes/migration/src/export-v1.sh --bucket $BUCKET',
#       'rm -rf /tmp/visitantes-export-v1'
#     ]" \
#     --query Command.CommandId --output text)
#   aws ssm wait command-executed --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" || true
#   aws ssm get-command-invocation --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" \
#     --query '{status: Status, stdout: StandardOutputContent, stderr: StandardErrorContent}'
# =============================================================================
set -euo pipefail
umask 077
export LC_ALL=C

BUCKET="${EXPORT_BUCKET:-}"
PREFIX="migracao"
REGION="${AWS_REGION:-us-east-1}"
PG_CONTAINER="${PG_CONTAINER:-pequenos-grupos-postgres}"
SSE="AES256"
SQL_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/export-v1.sql"

log() { echo "[export-v1] $*" >&2; }
die() { echo "[export-v1] ERRO: $*" >&2; exit "${2:-1}"; }
usage() { sed -n '/^# Uso (na EC2/,/^# Pré-requisitos/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'; }

need_value() { if [ "$#" -lt 2 ] || [ -z "$2" ]; then die "$1 precisa de um valor" 2; fi; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --bucket) need_value "$@"; BUCKET="$2"; shift 2 ;;
    --prefix) need_value "$@"; PREFIX="$2"; shift 2 ;;
    --region) need_value "$@"; REGION="$2"; shift 2 ;;
    --container) need_value "$@"; PG_CONTAINER="$2"; shift 2 ;;
    --sse) need_value "$@"; SSE="$2"; shift 2 ;;
    --sql) need_value "$@"; SQL_FILE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "argumento desconhecido: $1" 2 ;;
  esac
done

# --- validação dos argumentos (os valores entram em comandos e na saída JSON) ---------------
[ -n "$BUCKET" ] || { usage >&2; die "informe o bucket de destino (--bucket ou EXPORT_BUCKET)" 2; }
[[ "$BUCKET" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]] || die "nome de bucket inválido: $BUCKET" 2
PREFIX="${PREFIX%/}"
[[ "$PREFIX" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ && "$PREFIX" != *..* && "$PREFIX" != *//* ]] \
  || die "prefixo inválido: $PREFIX" 2
[[ "$REGION" =~ ^[a-z]{2}(-[a-z]+)+-[0-9]$ ]] || die "região inválida: $REGION" 2
[[ "$PG_CONTAINER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || die "nome de container inválido: $PG_CONTAINER" 2
case "$SSE" in AES256|aws:kms) ;; *) die "--sse deve ser AES256 ou aws:kms" 2 ;; esac

# --- pré-requisitos ---------------------------------------------------------------------
for cmd in docker aws python3; do
  command -v "$cmd" >/dev/null 2>&1 || die "comando '$cmd' não encontrado"
done
[ -r "$SQL_FILE" ] || die "SQL do export não encontrado: $SQL_FILE"
running="$(docker ps --format '{{.Names}}')" || die "não foi possível falar com o docker"
grep -qx -- "$PG_CONTAINER" <<<"$running" || die "container $PG_CONTAINER não está rodando"

# --- arquivo temporário privado, sempre apagado ------------------------------------------
WORK_DIR=""
cleanup() {
  if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then rm -rf -- "$WORK_DIR"; fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/visitantes-export.XXXXXX")"
OUT="$WORK_DIR/export.json"

# --- 1. leitura somente leitura ----------------------------------------------------------
log "lendo a v1 no container $PG_CONTAINER (transação READ ONLY)"
# As variáveis entre aspas simples são expandidas DENTRO do container, de propósito.
# shellcheck disable=SC2016
docker exec -i "$PG_CONTAINER" sh -c 'exec psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  <"$SQL_FILE" >"$OUT" || die "a consulta do export falhou (nada foi enviado)"

# --- 2. conferência e checksum (sem imprimir conteúdo) -----------------------------------
CHECK="$(PYTHONIOENCODING=utf-8 python3 - "$OUT" <<'PY'
import base64, hashlib, json, sys

path = sys.argv[1]
raw = open(path, "rb").read()
lines = raw.rstrip(b"\n").split(b"\n")
if len(lines) != 1:
    sys.exit("saída do psql com %d linhas; esperado 1" % len(lines))
doc = json.loads(raw)
if doc.get("schemaVersion") != 1:
    sys.exit("schemaVersion inesperado")
src = doc.get("source") or {}
if src.get("transactionReadOnly") is not True or src.get("transactionIsolation") != "repeatable read":
    sys.exit("o export não veio de uma transação REPEATABLE READ READ ONLY")
counts = doc.get("counts") or {}
for name in ("organizations", "users", "workflows", "stages", "visitors", "events"):
    if counts.get(name) != len(doc.get(name) or []):
        sys.exit("contagem de %s diferente da lista" % name)
digest = hashlib.sha256(raw).digest()
print(len(raw), digest.hex(), base64.b64encode(digest).decode("ascii"))
PY
)" || die "export inválido (nada foi enviado)"
read -r BYTES SHA256_HEX SHA256_B64 <<<"$CHECK"
[[ "$BYTES" =~ ^[0-9]+$ && "$SHA256_HEX" =~ ^[0-9a-f]{64}$ && "$SHA256_B64" =~ ^[A-Za-z0-9+/]{43}=$ ]] \
  || die "falha ao calcular o checksum"

# --- 3. envio ao S3 com SSE ---------------------------------------------------------------
ACCOUNT="$(aws sts get-caller-identity --region "$REGION" --query Account --output text)" \
  || die "não foi possível identificar a conta AWS da instância"
[[ "$ACCOUNT" =~ ^[0-9]{12}$ ]] || die "conta AWS inválida: $ACCOUNT"
KEY="$PREFIX/visitantes-v1-$(date -u +%Y%m%dT%H%M%SZ).json"
log "enviando $BYTES bytes para s3://$BUCKET/$KEY ($SSE)"
APPLIED_SSE="$(aws s3api put-object \
  --region "$REGION" \
  --bucket "$BUCKET" \
  --key "$KEY" \
  --body "$OUT" \
  --content-type application/json \
  --server-side-encryption "$SSE" \
  --checksum-sha256 "$SHA256_B64" \
  --expected-bucket-owner "$ACCOUNT" \
  --query ServerSideEncryption --output text)" || die "falha no envio ao S3"
[ "$APPLIED_SSE" = "$SSE" ] || die "o S3 respondeu ServerSideEncryption=$APPLIED_SSE (esperado $SSE)"

# --- 4. remove o arquivo local -----------------------------------------------------------
rm -f -- "$OUT"
[ ! -e "$OUT" ] || die "não foi possível apagar o arquivo local"
log "arquivo local apagado"

printf '{"ok":true,"uri":"s3://%s/%s","bytes":%s,"sha256":"%s","sse":"%s"}\n' \
  "$BUCKET" "$KEY" "$BYTES" "$SHA256_HEX" "$APPLIED_SSE"
