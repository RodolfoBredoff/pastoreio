#!/usr/bin/env bash
# =============================================================================
# pastoreio-idle-check.sh
#
# Roda NA EC2 a cada minuto (pastoreio-idle.timer, ver install-idle-shutdown.sh).
# Desliga a máquina quando passou o tempo configurado SEM requisição de usuário.
# A próxima visita liga de novo sozinha (Lambda "sob demanda", docs/SOB_DEMANDA.md).
#
# Segurança (na dúvida, NÃO desliga):
#   - nunca desliga nos primeiros MIN_UPTIME s depois do boot;
#   - nunca desliga com alertas, sincronização, backup ou deploy em andamento;
#   - só confia no contador do app se ele informar installed=true;
#   - resposta HTTP diferente de 200 (segredo errado, app mal configurado) = NÃO desliga;
#   - só considera "app fora do ar" quando NÃO há conexão (HTTP 000), e mesmo assim só
#     desliga depois de APP_DOWN_GRACE s de boot (evita manter a máquina ligada à toa).
#
# Antes de desligar: backup do banco (se o último tiver mais de BACKUP_MAX_AGE_H horas) e uma última
# sincronização do buffer de confirmações offline.
#
# Variáveis (todas opcionais; as de teste existem para simular a máquina):
#   PASTOREIO_ENV_FILE            /opt/pequenos-grupos/.env
#   PASTOREIO_IDLE_URL            http://127.0.0.1:80/api/internal/idle
#   PASTOREIO_SYNC_URL            http://127.0.0.1:80/api/cron/sync-attendance-buffer
#   PASTOREIO_IDLE_LIMIT_SECONDS  600
#   PASTOREIO_MIN_UPTIME_SECONDS  600
#   PASTOREIO_APP_DOWN_GRACE_SECONDS 1800
#   PASTOREIO_BACKUP_MAX_AGE_HOURS   20
#   PASTOREIO_STATE_DIR           /var/lib/pastoreio
#   PASTOREIO_IDLE_DRY_RUN        1 = só registra a decisão, não faz backup nem desliga
#   (teste) PASTOREIO_UPTIME_FILE, PASTOREIO_SHUTDOWN_CMD, PASTOREIO_BACKUP_CMD,
#           PASTOREIO_UNIT_ACTIVE_CMD, PASTOREIO_BUSY_PROC_PATTERN
# =============================================================================
set -uo pipefail

ENV_FILE="${PASTOREIO_ENV_FILE:-/opt/pequenos-grupos/.env}"
IDLE_URL="${PASTOREIO_IDLE_URL:-http://127.0.0.1:80/api/internal/idle}"
SYNC_URL="${PASTOREIO_SYNC_URL:-http://127.0.0.1:80/api/cron/sync-attendance-buffer}"
IDLE_LIMIT="${PASTOREIO_IDLE_LIMIT_SECONDS:-600}"
MIN_UPTIME="${PASTOREIO_MIN_UPTIME_SECONDS:-600}"
APP_DOWN_GRACE="${PASTOREIO_APP_DOWN_GRACE_SECONDS:-1800}"
BACKUP_MAX_AGE_H="${PASTOREIO_BACKUP_MAX_AGE_HOURS:-20}"
STATE_DIR="${PASTOREIO_STATE_DIR:-/var/lib/pastoreio}"
DRY_RUN="${PASTOREIO_IDLE_DRY_RUN:-0}"
UPTIME_FILE="${PASTOREIO_UPTIME_FILE:-/proc/uptime}"
SHUTDOWN_CMD="${PASTOREIO_SHUTDOWN_CMD:-systemctl poweroff}"
BACKUP_CMD="${PASTOREIO_BACKUP_CMD:-systemctl start pastoreio-db-backup.service}"
UNIT_ACTIVE_CMD="${PASTOREIO_UNIT_ACTIVE_CMD:-systemctl is-active --quiet}"
# Processos que indicam deploy, migração ou dump em andamento (override só para teste)
BUSY_PROC_PATTERN="${PASTOREIO_BUSY_PROC_PATTERN:-docker-compose|docker compose|docker pull|ec2-deploy-migrate|pg_dump}"
BUSY_UNITS=(pastoreio-alerts.service attendance-sync.service pastoreio-db-backup.service)

mkdir -p "$STATE_DIR"
log() { echo "[idle-check] $*"; echo "$(date +%Y-%m-%dT%H:%M:%S%z) $*" > "$STATE_DIR/last-decision" 2>/dev/null || true; }

# Uma execução por vez
exec 9>"$STATE_DIR/idle.lock"
if command -v flock >/dev/null 2>&1 && ! flock -n 9; then
  echo "[idle-check] outra execução em andamento"; exit 0
fi

env_get() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"'; }
json_get() { # json_get <chave> <json>
  if command -v jq >/dev/null 2>&1; then printf '%s' "$2" | jq -r --arg k "$1" '.[$k] // empty' 2>/dev/null
  else printf '%s' "$2" | python3 -c "import sys,json
try: d=json.load(sys.stdin); v=d.get('$1'); print('' if v is None else str(v).lower() if isinstance(v,bool) else v)
except Exception: pass" 2>/dev/null; fi
}

UPTIME=$(cut -d. -f1 < "$UPTIME_FILE" 2>/dev/null || echo 0)
[[ "$UPTIME" =~ ^[0-9]+$ ]] || UPTIME=0

# 1) Recém-ligada
if (( UPTIME < MIN_UPTIME )); then log "mantida: ligada há ${UPTIME}s (mínimo ${MIN_UPTIME}s)"; exit 0; fi

# 2) Serviços em andamento (alertas, sincronização, backup)
for unit in "${BUSY_UNITS[@]}"; do
  if $UNIT_ACTIVE_CMD "$unit" 2>/dev/null; then log "mantida: $unit em andamento"; exit 0; fi
done

# 3) Deploy / migração / dump em andamento
if pgrep -f "$BUSY_PROC_PATTERN" >/dev/null 2>&1; then log "mantida: deploy, migração ou backup em andamento"; exit 0; fi

# 4) Quanto tempo sem requisição de usuário?
SECRET="$(env_get CRON_SECRET)"
if [[ -z "$SECRET" ]]; then log "mantida: CRON_SECRET ausente em $ENV_FILE (não dá para consultar o app)"; exit 0; fi
BODY_FILE="$(mktemp)"; trap 'rm -f "$BODY_FILE"' EXIT
HTTP_CODE=$(curl -sS -m 5 -o "$BODY_FILE" -w '%{http_code}' -H "Authorization: Bearer $SECRET" "$IDLE_URL" 2>/dev/null || true)
HTTP_CODE="${HTTP_CODE:-000}"

REASON=""
if [[ "$HTTP_CODE" == "000" ]]; then
  # Sem conexão: app fora do ar. Só desliga depois do prazo de carência, para não ficar ligada à toa.
  if (( UPTIME < APP_DOWN_GRACE )); then log "mantida: app sem resposta, mas só ${UPTIME}s de boot (carência ${APP_DOWN_GRACE}s)"; exit 0; fi
  REASON="app sem resposta há mais de ${APP_DOWN_GRACE}s de boot"
  SKIP_SYNC=1
elif [[ "$HTTP_CODE" != "200" ]]; then
  log "mantida: app respondeu HTTP $HTTP_CODE (segredo ou configuração incorretos); NÃO desliga"; exit 0
else
  BODY="$(cat "$BODY_FILE")"
  INSTALLED="$(json_get installed "$BODY")"
  IDLE_S="$(json_get idleSeconds "$BODY")"
  if [[ "$INSTALLED" != "true" ]]; then log "mantida: o contador de atividade do app não está ativo (installed=$INSTALLED)"; exit 0; fi
  if ! [[ "$IDLE_S" =~ ^[0-9]+$ ]]; then log "mantida: resposta inválida do app ($BODY)"; exit 0; fi
  if (( IDLE_S < IDLE_LIMIT )); then log "mantida: ocioso há ${IDLE_S}s (limite ${IDLE_LIMIT}s)"; exit 0; fi
  REASON="ocioso há ${IDLE_S}s (limite ${IDLE_LIMIT}s)"
  SKIP_SYNC=0
fi

# 5) Desligar
if [[ "$DRY_RUN" == "1" ]]; then log "SIMULAÇÃO: desligaria agora ($REASON)"; exit 0; fi
log "desligando: $REASON"

# 5a) Backup, se o último for antigo
MARKER="$STATE_DIR/last-backup-epoch"
NOW=$(date +%s); LAST=$(cat "$MARKER" 2>/dev/null || echo 0); [[ "$LAST" =~ ^[0-9]+$ ]] || LAST=0
if (( NOW - LAST > BACKUP_MAX_AGE_H * 3600 )); then
  if $BACKUP_CMD; then echo "$NOW" > "$MARKER"; log "backup do banco concluído"
  else log "ATENÇÃO: backup do banco FALHOU; desligando mesmo assim (dados seguem no disco)"; fi
fi

# 5b) Última sincronização do buffer de confirmações offline (melhor esforço)
if [[ "${SKIP_SYNC:-0}" != "1" ]]; then
  SYNC_SECRET="$(env_get ATTENDANCE_SNAPSHOT_SECRET)"
  if [[ -n "$SYNC_SECRET" ]]; then
    curl -sS -m 120 -X POST -H "Authorization: Bearer $SYNC_SECRET" "$SYNC_URL" >/dev/null 2>&1 \
      && log "sincronização final do buffer concluída" || log "sincronização final do buffer falhou (itens ficam no DynamoDB)"
  fi
fi

# O comando de desligamento da instância EC2 PARA a máquina (não termina): comportamento "stop"
log "executando desligamento"
$SHUTDOWN_CMD
