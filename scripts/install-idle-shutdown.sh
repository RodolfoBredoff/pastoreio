#!/usr/bin/env bash
# =============================================================================
# install-idle-shutdown.sh
#
# Rodar NA EC2 (sudo). Instala o desligamento por ociosidade:
#   /usr/local/bin/pastoreio-idle-check.sh   (cópia de scripts/pastoreio-idle-check.sh)
#   pastoreio-idle.service + pastoreio-idle.timer (a cada minuto)
#
# Modos:
#   --dry-run  (padrão) só REGISTRA o que faria; nunca desliga nem faz backup.
#   --live     desliga de verdade após 10 min sem requisição de usuário.
# Rode primeiro em --dry-run, confira o log por algum tempo e depois troque para --live.
#
# Pré-requisitos no app: instrumentation.ts + /api/internal/idle (deploy do app) e CRON_SECRET no .env.
#
# Uso:      sudo bash scripts/install-idle-shutdown.sh [--dry-run|--live] [--app-dir /opt/pequenos-grupos] [--limit 600]
# Log:      journalctl -u pastoreio-idle.service -n 20 --no-pager     |   cat /var/lib/pastoreio/last-decision
# Remover:  sudo systemctl disable --now pastoreio-idle.timer &&
#           sudo rm /etc/systemd/system/pastoreio-idle.{service,timer} /usr/local/bin/pastoreio-idle-check.sh &&
#           sudo systemctl daemon-reload
# =============================================================================
set -euo pipefail
APP_DIR="/opt/pequenos-grupos"
MODE="dry-run"
LIMIT="600"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-dir) APP_DIR="$2"; shift 2 ;;
    --dry-run) MODE="dry-run"; shift ;;
    --live)    MODE="live"; shift ;;
    --limit)   LIMIT="$2"; shift 2 ;;
    *) echo "Argumento desconhecido: $1" >&2; exit 1 ;;
  esac
done
[[ "$LIMIT" =~ ^[0-9]+$ ]] && (( LIMIT >= 120 )) || { echo "--limit deve ser um número de segundos >= 120" >&2; exit 1; }
if [[ $EUID -ne 0 ]]; then echo "Rode com sudo." >&2; exit 1; fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/pastoreio-idle-check.sh"
ENV_FILE="$APP_DIR/.env"
[[ -f "$SRC" ]] || { echo "$SRC não encontrado" >&2; exit 1; }
[[ -f "$ENV_FILE" ]] || { echo "$ENV_FILE não encontrado" >&2; exit 1; }
grep -qE '^CRON_SECRET=.{16,}' "$ENV_FILE" || { echo "CRON_SECRET ausente (ou curto) em $ENV_FILE. Rode scripts/install-alerts-timer.sh antes." >&2; exit 1; }
command -v curl >/dev/null || { echo "curl não encontrado" >&2; exit 1; }
command -v python3 >/dev/null || command -v jq >/dev/null || { echo "precisa de python3 ou jq" >&2; exit 1; }

install -m 700 "$SRC" /usr/local/bin/pastoreio-idle-check.sh
mkdir -p /var/lib/pastoreio

DRY=0; [[ "$MODE" == "dry-run" ]] && DRY=1
cat > /etc/systemd/system/pastoreio-idle.service <<EOF
[Unit]
Description=Desliga a EC2 do Pastoreio apos ${LIMIT}s sem requisicao de usuario (modo: ${MODE})
After=network-online.target docker.service
[Service]
Type=oneshot
Environment=PASTOREIO_ENV_FILE=${ENV_FILE}
Environment=PASTOREIO_IDLE_LIMIT_SECONDS=${LIMIT}
Environment=PASTOREIO_IDLE_DRY_RUN=${DRY}
ExecStart=/usr/local/bin/pastoreio-idle-check.sh
EOF

cat > /etc/systemd/system/pastoreio-idle.timer <<'EOF'
[Unit]
Description=Verifica ociosidade do Pastoreio a cada minuto
[Timer]
OnBootSec=2min
OnUnitActiveSec=60s
AccuracySec=10s
[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now pastoreio-idle.timer
systemctl list-timers pastoreio-idle.timer --no-pager
echo
echo "Modo: $MODE (limite de ociosidade: ${LIMIT}s)"
if [[ "$MODE" == "dry-run" ]]; then
  echo "SIMULAÇÃO: nada será desligado. Para valer: sudo bash scripts/install-idle-shutdown.sh --live"
else
  echo "ATENÇÃO: a máquina será desligada após ${LIMIT}s sem requisição de usuário."
fi
