#!/usr/bin/env bash
# Prueba infra/ec2/check-google-ops-health.sh con curl simulado.
set -uo pipefail
SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/infra/ec2/check-google-ops-health.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir "$T/bin"
cat >"$T/bin/curl" <<'CURL'
#!/usr/bin/env bash
if [[ "$*" == *--config* ]]; then
  cat >/dev/null
  [[ -z "${FALLA_TELEGRAM:-}" ]] || exit 22
  printf '%s\n' "$@" >>"$T/avisos"
  exit 0
fi
[[ "$HTTP" != 000 ]] || exit 7
while [[ "$1" != -o ]]; do shift; done
printf '%s' "$CUERPO" >"$2"
printf '%s' "$HTTP"
CURL
chmod +x "$T/bin/curl"
export T PATH="$T/bin:$PATH" OPS_HEALTH_STATE_FILE="$T/estado" CRON_SECRET=cron-secreto
export TELEGRAM_BOT_TOKEN=token-secreto USER_TELEGRAM_ID=1

FALLOS=0
# correr <http> <estado> <código esperado> <texto esperado en el aviso; vacío = sin aviso> <nombre>
correr() {
  local salida codigo aviso
  : >"$T/avisos"
  salida="$(HTTP="$1" CUERPO="{\"status\":\"$2\",\"pendingGoogle\":4,\"googleErrors\":0,\"staleClaims\":0,\"googlePost\":{\"inciertas\":2,\"enviandoObsoletas\":1,\"reservadasAtrasadas\":0}}" bash "$SCRIPT" 2>&1)"
  codigo=$?
  aviso="$(cat "$T/avisos")"
  if [[ $codigo == "$3" && "$salida" != *secreto* ]] &&
    { [[ -n "$4" && "$aviso" == *"$4"* ]] || [[ -z "$4$aviso" ]]; }; then
    echo "ok    $5"
  else
    echo "FALLA $5 (código $codigo) $salida $aviso"
    FALLOS=$((FALLOS + 1))
  fi
}

correr 200 ok 0 "" "sano: no avisa"
FALLA_TELEGRAM=1 correr 503 critico 1 "" "Telegram caído: no guarda el estado"
correr 503 critico 1 "envíos inciertos: 3" "crítico: avisa con el detalle"
correr 503 critico 1 "" "crítico repetido: no insiste"
echo "critico $(($(date +%s) - 90000))" >"$T/estado"
correr 503 critico 1 "crítico" "crítico de más de un día: recuerda"
correr 200 degradado 0 "demoras o errores" "pasa a degradado: avisa"
correr 200 ok 0 "volvieron a la normalidad" "se recupera: avisa"
correr 200 ok 0 "" "sano repetido: no insiste"
correr 000 ok 1 "HTTP 000" "aplicación caída: crítico"
rm "$T/estado"
correr 401 ok 1 "HTTP 401" "respuesta inesperada: crítico"
rm "$T/estado"
TELEGRAM_BOT_TOKEN='' correr 503 critico 1 "" "sin Telegram configurado: no avisa"

((FALLOS == 0)) || exit 1
echo "Todas las pruebas pasaron"
