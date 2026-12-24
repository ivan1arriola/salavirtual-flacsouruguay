#!/usr/bin/env bash
# Avisa por Telegram cuando cambia el estado de las operaciones de Google y,
# si sigue mal, una vez por día. Lee TELEGRAM_BOT_TOKEN y USER_TELEGRAM_ID de
# /etc/flacso/ops-health-telegram.env, que la aplicación no puede leer.
set -euo pipefail
umask 077
url="http://127.0.0.1:3101/api/v1/operaciones/estado"
state_file="${OPS_HEALTH_STATE_FILE:-/run/salavirtual-google-ops-alert.state}"
body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# Los reintentos evitan una alarma falsa mientras un despliegue reinicia la web.
http_code="$(curl --silent --show-error --max-time 15 --retry 3 --retry-delay 5 --retry-connrefused \
  -o "$body" -w '%{http_code}' \
  -H "Authorization: Bearer ${CRON_SECRET:?CRON_SECRET no configurado}" "$url")" || http_code="000"
{
  read -r state
  read -r detail
} < <(python3 - "$body" "$http_code" <<'PY'
import json,sys
state,detail="critico",f"La aplicación no respondió bien (HTTP {sys.argv[2]})."
try:
    with open(sys.argv[1], encoding="utf-8") as file:
        data=json.load(file)
    if sys.argv[2] in ("200","503") and data.get("status") in ("ok","degradado","critico"):
        post=data["googlePost"]
        state=data["status"]
        detail=(f"Pendientes: {int(data['pendingGoogle'])}, con error: {int(data['googleErrors'])}, "
                f"trabadas: {int(data['staleClaims'])}, envíos inciertos: {int(post['inciertas']) + int(post['enviandoObsoletas'])}, "
                f"envíos atrasados: {int(post['reservadasAtrasadas'])}.")
except (ValueError, OSError, KeyError, TypeError, AttributeError):
    pass
sys.stdout.reconfigure(encoding="utf-8")
print(state)
print(detail)
PY
)

now="$(date +%s)"
last_state="ok"
last_time=0
if [[ -r "$state_file" ]]; then
  read -r last_state last_time < "$state_file" || true
fi

if [[ "$state" != "$last_state" || ( "$state" != "ok" && $((now - last_time)) -ge 86400 ) ]]; then
  case "$state" in
    ok) title="✅ Sala Virtual: las operaciones de Google volvieron a la normalidad" ;;
    degradado) title="⚠️ Sala Virtual: operaciones de Google con demoras o errores" ;;
    *) title="🔴 Sala Virtual: operaciones de Google en estado crítico" ;;
  esac
  if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${USER_TELEGRAM_ID:-}" ]]; then
    echo "Estado $state sin aviso: falta configurar Telegram. $detail" >&2
  # El token va por stdin para que no aparezca en la lista de procesos.
  elif printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" |
    curl --config - --fail --silent --output /dev/null --max-time 15 --retry 2 \
      --data-urlencode "chat_id=$USER_TELEGRAM_ID" --data-urlencode "text=$title"$'\n'"$detail"; then
    echo "Aviso enviado: $state. $detail"
    printf '%s %s\n' "$state" "$now" > "$state_file"
  else
    # Sin guardar el estado, la próxima corrida vuelve a intentarlo.
    echo "No se pudo enviar el aviso de Telegram. Estado $state. $detail" >&2
  fi
fi
[[ "$state" != "critico" ]]
