#!/usr/bin/env bash
# Cópia de segurança diária: banco do chat/Workspace e dados da agenda. Só lê a produção.
# Um arquivo por dia da semana (1 = segunda ... 7 = domingo), trocado na semana seguinte: guarda 7 dias sem apagar nada.
# Um arquivo só recebe o nome final depois de conferido: cópia pela metade nunca substitui uma boa.
# Não inclui os anexos do chat (uploads/) nem os arquivos .env.
set -euo pipefail
umask 077

DESTINO="${BACKUP_DESTINO:-/home/noc/backups/diario}"
ENV_CHAT="${BACKUP_ENV:-/home/noc/internal-chat/.env}"
AGENDA="${BACKUP_AGENDA:-/home/noc/technician-schedule/api/data}"
DIA=$(date +%u)

mkdir -p "$DESTINO"
exec 9>"$DESTINO/.trava"
flock -n 9 || { echo "$(date '+%F %T') já há uma cópia em andamento"; exit 1; }
trap 'echo "$(date "+%F %T") FALHOU na linha $LINENO"' ERR

livre=$(df --output=avail -B1048576 "$DESTINO" | tail -1)
[ "$livre" -gt 5120 ] || { echo "$(date '+%F %T') FALHOU: só ${livre} MB livres"; exit 1; }

ler() { grep -E "^$1=" "$ENV_CHAT" | tail -1 | cut -d= -f2- | sed -E "s/^([\"'])(.*)\1$/\2/"; }

# A senha vai pelo ambiente (MYSQL_PWD): na linha de comando apareceria no ps.
MYSQL_PWD="$(ler DB_PASSWORD)" nice -n 15 mysqldump --single-transaction --quick --routines --no-tablespaces \
  -h "$(ler DB_HOST)" -P "$(ler DB_PORT)" -u "$(ler DB_USER)" "$(ler DB_NAME)" | nice -n 15 gzip > "$DESTINO/chat.parcial"
zcat "$DESTINO/chat.parcial" | tail -1 | grep -q "Dump completed"
mv "$DESTINO/chat.parcial" "$DESTINO/chat_interno-$DIA.sql.gz"

# tar devolve 1 quando um arquivo muda durante a leitura (a agenda grava o tempo todo): aceitável; 2 é erro.
nice -n 15 tar -czf "$DESTINO/agenda.parcial" -C "$(dirname "$AGENDA")" "$(basename "$AGENDA")" || [ $? -eq 1 ]
gzip -t "$DESTINO/agenda.parcial"
mv "$DESTINO/agenda.parcial" "$DESTINO/agenda-$DIA.tar.gz"

echo "$(date '+%F %T') ok: $(du -h "$DESTINO/chat_interno-$DIA.sql.gz" | cut -f1) chat, $(du -h "$DESTINO/agenda-$DIA.tar.gz" | cut -f1) agenda"
