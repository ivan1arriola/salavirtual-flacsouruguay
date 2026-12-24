#!/usr/bin/env bash
# Avisa por Telegram el resultado de un despliegue. Nunca hace fallar al workflow.
# Entorno: TELEGRAM_BOT_TOKEN, USER_TELEGRAM_ID, RESULTADO, SHA, TITULO, SEGUNDOS, URL_EJECUCION.
set -uo pipefail

if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${USER_TELEGRAM_ID:-}" ]]; then
  echo "::warning::Sin aviso: faltan TELEGRAM_BOT_TOKEN o USER_TELEGRAM_ID en el entorno production."
  exit 0
fi

case "${RESULTADO:-}" in
  desplegado) encabezado="✅ Sala Virtual desplegada" ;;
  rollback) encabezado="↩️ Sala Virtual: rollback completado" ;;
  sin-cambios) encabezado="ℹ️ Sala Virtual: el commit ya estaba activo" ;;
  estado) encabezado="ℹ️ Sala Virtual: consulta de estado" ;;
  obsoleto) encabezado="⏭️ Sala Virtual: despliegue omitido, hay un commit más nuevo" ;;
  revertido) encabezado="⚠️ Sala Virtual: el despliegue falló y se restauró la versión anterior" ;;
  ci-fallido) encabezado="⛔ Sala Virtual: no se despliega, falló el CI" ;;
  *) encabezado="❌ Sala Virtual: falló el despliegue" ;;
esac

mensaje="$encabezado"
[[ -z "${SHA:-}" ]] || mensaje+=$'\n'"${SHA:0:7} ${TITULO:-}"
[[ -z "${SEGUNDOS:-}" ]] || mensaje+=$'\n'"Duración: $((SEGUNDOS / 60)) min $((SEGUNDOS % 60)) s"
mensaje+=$'\n'"${URL_EJECUCION:-}"

# El token va por stdin y sin parse_mode el texto del commit no necesita escaparse.
if printf 'url = "%s/bot%s/sendMessage"\n' "${TELEGRAM_API:-https://api.telegram.org}" "$TELEGRAM_BOT_TOKEN" |
  curl --config - --fail --silent --output /dev/null --max-time 15 --retry 2 \
    --data-urlencode "chat_id=$USER_TELEGRAM_ID" --data-urlencode "text=$mensaje" \
    --data "disable_web_page_preview=true"; then
  echo "Aviso enviado."
else
  echo "::warning::No se pudo enviar el aviso de Telegram."
fi
exit 0
