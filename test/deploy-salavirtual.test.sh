#!/usr/bin/env bash
# Prueba infra/ec2/flacso-deploy-salavirtual.sh sin root (raíz temporal y comandos del sistema simulados)
# y scripts/notificar-telegram.sh.
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REPO/infra/ec2/flacso-deploy-salavirtual.sh"
[[ $EUID -ne 0 ]] || { echo "Ejecutar sin root: como root el script usa las rutas reales." >&2; exit 1; }

T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
export FLACSO_TEST_ROOT="$T/raiz"
BASE="$FLACSO_TEST_ROOT/srv/apps/salavirtual-flacso"
UNIDADES="$FLACSO_TEST_ROOT/etc/systemd/system"
ESTADO="$FLACSO_TEST_ROOT/var/lib/flacso-deploy/salavirtual"
FALLOS=0
A="$(printf 'a%.0s' {1..40})"
B="$(printf 'b%.0s' {1..40})"
C="$(printf 'c%.0s' {1..40})"

mkdir -p "$T/bin"
simular() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$T/bin/$1"; chmod +x "$T/bin/$1"; }
# shellcheck disable=SC2016
{
  simular runuser '[[ ! -e /proc/$$/fd/9 ]] || touch "$FLACSO_TEST_ROOT/bloqueo-heredado"; shift 3; [[ "$1" != env ]] || { shift 2; while [[ "$1" == *=* ]]; do shift; done; }; exec "$@"'
  simular sleep '[[ ! -e "$FLACSO_TEST_ROOT/interrumpir" ]] || kill -TERM $PPID'
  simular systemctl 'echo "$*" >>"$FLACSO_TEST_ROOT/systemctl.log"; [[ "$1" != is-active ]] || echo active'
  simular node 'echo "migrar" >>"$FLACSO_TEST_ROOT/systemctl.log"
    [[ ! -e "$FLACSO_TEST_ROOT/migracion-falla" ]] || { echo "Key (email)=(persona@example.org)"; exit 1; }
    echo "Datasource db en host-privado"; echo "No pending migrations to apply."'
  simular curl 'if [[ "$*" == *api/health* ]]; then
      [[ ! -e "$FLACSO_TEST_ROOT/srv/apps/salavirtual-flacso/current/enfermo" ]] || exit 22
      echo "{\"database\":\"ok\"}"; exit 0
    fi
    url="$(cat)"; url="${url#*salavirtual/}"; while [[ "$1" != --output ]]; do shift; done
    cp "$FLACSO_TEST_ROOT/s3/${url%%\?*}" "$2"'
}
export PATH="$T/bin:$PATH"

# artefacto <sha> <commits> [archivo extra]
artefacto() {
  local d="$T/armado"
  rm -rf "$d"
  mkdir -p "$d"/{.next/static,.next/node_modules,node_modules/@prisma/client,prisma/migrations,prisma-cli/node_modules/prisma/build,sistema}
  touch "$d"/{server.js,zoom-archivos-worker.cjs,prisma/schema.prisma,prisma-cli/node_modules/prisma/build/index.js}
  ln -s ../../node_modules/@prisma/client "$d/.next/node_modules/cliente"
  echo unidad >"$d/sistema/salavirtual.service"
  printf '{"sha":"%s","commits":%s}\n' "$1" "$2" >"$d/release.json"
  [[ -z "${3:-}" ]] || eval "$3"
  tar -C "$d" -czf "$FLACSO_TEST_ROOT/s3/$1.tar.gz" .
}
reiniciar() {
  chmod -R u+w "$FLACSO_TEST_ROOT" 2>/dev/null
  rm -rf "$FLACSO_TEST_ROOT"
  mkdir -p "$BASE"/{releases,shared} "$ESTADO/staging" "$UNIDADES" "$FLACSO_TEST_ROOT/s3"
  touch "$BASE/shared/.env.production"
  echo unidad >"$UNIDADES/salavirtual.service"
}
url() { echo "https://flacso-deploy-artifacts-577638382865.s3.us-east-1.amazonaws.com/salavirtual/$1.tar.gz?X-Amz-Signature=abc"; }
suma() { sha256sum "$FLACSO_TEST_ROOT/s3/$1.tar.gz" | cut -d' ' -f1; }
desplegar() { SALIDA="$(bash "$SCRIPT" deploy "$1" "${2:-$(suma "$1")}" "${3:-$(url "$1")}" 2>&1)"; CODIGO=$?; }
activo() { basename "$(readlink -f "$BASE/current")"; }
registro() { cat "$FLACSO_TEST_ROOT/systemctl.log" 2>/dev/null; }

comprobar() {
  local nombre="$1"
  shift
  if "$@"; then echo "ok    $nombre"; else
    echo "FALLA $nombre"
    printf '%s\n' "${SALIDA:-}" | sed 's/^/      /'
    FALLOS=$((FALLOS + 1))
  fi
}
es() { [[ "$1" == "$2" ]]; }
contiene() { [[ "$1" == *"$2"* ]]; }
no_contiene() { [[ "$1" != *"$2"* ]]; }
limpio() { [[ -z "$(ls -A "$ESTADO/staging")" && -z "$(find "$BASE/releases" -maxdepth 1 -name '.nuevo-*')" ]]; }
worker_al_final() { [[ "$(registro | grep zoom-archivos | tail -n 1)" == "restart salavirtual-zoom-archivos.service" ]]; }
rechazado() { [[ $CODIGO -ne 0 && "$(activo)" == "$A" ]] && limpio && no_contiene "$(registro)" "migrar"; }
con_a_activo() {
  reiniciar
  artefacto "$A" 10
  desplegar "$A"
  : >"$FLACSO_TEST_ROOT/systemctl.log"
}

reiniciar
artefacto "$A" 10
desplegar "$A"
comprobar "primer despliegue" es "$CODIGO $(activo)" "0 $A"
comprobar "informa el resultado" contiene "$SALIDA" "RESULTADO=desplegado"
comprobar "detiene el worker, migra, reinicia la web y arranca el worker" es \
  "$(registro | grep -vE '^is-' | tr '\n' '|')" \
  "stop salavirtual-zoom-archivos.service|migrar|restart salavirtual.service|restart salavirtual-zoom-archivos.service|"
comprobar "no publica el host de la base" no_contiene "$SALIDA" "host-privado"
comprobar "borra los temporales" limpio
comprobar "los procesos sin privilegios no heredan el bloqueo" test ! -e "$FLACSO_TEST_ROOT/bloqueo-heredado"

con_a_activo
desplegar "$A"
comprobar "repetir el mismo commit no hace nada" es "$CODIGO $(registro)" "0 "
comprobar "informa sin cambios" contiene "$SALIDA" "RESULTADO=sin-cambios"

artefacto "$B" 11
desplegar "$B"
comprobar "commit nuevo" es "$CODIGO $(activo) $(cat "$ESTADO/anterior")" "0 $B $A"
desplegar "$A"
comprobar "rechaza un commit anterior al activo" es "$CODIGO $(activo)" "75 $B"
SALIDA="$(bash "$SCRIPT" rollback "$A" 2>&1)"; CODIGO=$?
comprobar "rollback explícito" es "$CODIGO $(activo)" "0 $A"
comprobar "el rollback avisa sobre las migraciones" contiene "$SALIDA" "NO se revirtieron"
desplegar "$B"
comprobar "vuelve a avanzar después del rollback" es "$CODIGO $(activo)" "0 $B"
SALIDA="$(bash "$SCRIPT" rollback "$C" 2>&1)"; CODIGO=$?
comprobar "rollback a un release inexistente" es "$CODIGO $(activo)" "1 $B"

con_a_activo
artefacto "$B" 11
desplegar "$B" "$(printf '0%.0s' {1..64})"
comprobar "checksum incorrecto" rechazado
desplegar "$B" "$(suma "$B")" "$(url "$A")"
comprobar "URL de otro commit" es "$CODIGO" 2
# shellcheck disable=SC2016
for origen in 'https://example.org/salavirtual/x.tar.gz?a' "$(url "$B")"'$(id)' "$(url "$B") -o x" ''; do
  desplegar "$B" "$(suma "$B")" "${origen:- }"
  comprobar "origen inválido: ${origen:0:40}" es "$CODIGO" 2
done
for sha in "" "main" "${A}x" "../$A" "${A^^}"; do
  SALIDA="$(bash "$SCRIPT" deploy "$sha" x y 2>&1)"; CODIGO=$?
  comprobar "SHA inválido: '$sha'" es "$CODIGO" 2
done
SALIDA="$(bash "$SCRIPT" "status;id" 2>&1)"; CODIGO=$?
comprobar "acción inválida" es "$CODIGO" 2

# shellcheck disable=SC2016
while IFS='|' read -r nombre extra; do
  artefacto "$B" 11 "$extra"
  desplegar "$B"
  comprobar "rechaza artefacto: $nombre" rechazado
done <<'CASOS'
con .env|touch "$d/.env"
con .env anidado|touch "$d/public.env"; mkdir "$d/x"; touch "$d/x/.env.production"
enlace absoluto|ln -s /etc/passwd "$d/enlace"
enlace relativo que escapa|ln -s ../../../shared "$d/enlace"
tubería|mkfifo "$d/tubo"
sin server.js|rm "$d/server.js"
sin Prisma CLI|rm -r "$d/prisma-cli"
manifiesto de otro commit|sed -i s/b/c/g "$d/release.json"
manifiesto con código|echo '{"sha":"$(id)","commits":1}' >"$d/release.json"
CASOS
echo x >"$T/x"
tar -C "$T" -czf "$FLACSO_TEST_ROOT/s3/$B.tar.gz" --transform 's#^x$#../../escape#' -P x
desplegar "$B"
comprobar "rechaza rutas con .." rechazado
echo basura >"$FLACSO_TEST_ROOT/s3/$B.tar.gz"
desplegar "$B"
comprobar "rechaza un archivo que no es tar.gz" rechazado
rm "$FLACSO_TEST_ROOT/s3/$B.tar.gz"
desplegar "$B" "$(printf '0%.0s' {1..64})"
comprobar "descarga fallida" rechazado

con_a_activo
artefacto "$B" 11
touch "$FLACSO_TEST_ROOT/migracion-falla"
desplegar "$B"
comprobar "migración fallida: sigue el release anterior" es "$CODIGO $(activo)" "1 $A"
comprobar "migración fallida: no publica datos" no_contiene "$SALIDA" "persona@example.org"
comprobar "migración fallida: el detalle queda en el servidor" grep -q persona "$ESTADO/migracion.log"
comprobar "migración fallida: el worker vuelve a arrancar" worker_al_final
comprobar "migración fallida: no reinicia la web" no_contiene "$(registro)" "restart salavirtual.service"
rm "$FLACSO_TEST_ROOT/migracion-falla"
desplegar "$B"
comprobar "reintento después de una migración fallida" es "$CODIGO $(activo)" "0 $B"

con_a_activo
# shellcheck disable=SC2016
artefacto "$B" 11 'touch "$d/enfermo"'
desplegar "$B"
comprobar "healthcheck fallido: vuelve al anterior" es "$CODIGO $(activo)" "1 $A"
comprobar "healthcheck fallido: informa revertido" contiene "$SALIDA" "RESULTADO=revertido"
comprobar "healthcheck fallido: el worker vuelve a arrancar" worker_al_final

touch "$FLACSO_TEST_ROOT/interrumpir"
: >"$FLACSO_TEST_ROOT/systemctl.log"
desplegar "$B"
comprobar "interrupción durante el healthcheck: vuelve al anterior" es "$CODIGO $(activo)" "143 $A"
comprobar "interrupción durante el healthcheck: el worker vuelve a arrancar" worker_al_final

con_a_activo
artefacto "$B" 11
(
  exec 8>>"$ESTADO/deploy.lock"
  flock 8
  desplegar "$B"
  comprobar "bloqueo ocupado: no toca nada" es "$CODIGO $(activo) $(registro)" "3 $A "
  exit "$FALLOS"
)
FALLOS=$?

SALIDA="$(bash "$SCRIPT" status 2>&1)"; CODIGO=$?
comprobar "status" contiene "$CODIGO $SALIDA" "0 Activo:   $A"
echo otra >"$UNIDADES/salavirtual.service"
SALIDA="$(bash "$SCRIPT" status 2>&1)"
comprobar "avisa si una unidad instalada difiere" contiene "$SALIDA" "salavirtual.service difiere"

avisar() {
  SALIDA="$(env TELEGRAM_BOT_TOKEN=123:secreto USER_TELEGRAM_ID=1 SHA="$A" URL_EJECUCION=https://example.org "$@" \
    bash "$REPO/scripts/notificar-telegram.sh" 2>&1)"
  CODIGO=$?
}
# shellcheck disable=SC2016
simular curl 'cat >"$FLACSO_TEST_ROOT/telegram"; printf "%s\n" "$@" >>"$FLACSO_TEST_ROOT/telegram"; exit "${CURL_CODIGO:-0}"'
avisar RESULTADO=desplegado SEGUNDOS=125 'TITULO=fix: a_b *c* <d> & "e"'
ENVIADO="$(cat "$FLACSO_TEST_ROOT/telegram")"
comprobar "Telegram: envía el título sin alterarlo" contiene "$ENVIADO" 'aaaaaaa fix: a_b *c* <d> & "e"'
comprobar "Telegram: informa la duración" contiene "$ENVIADO" "2 min 5 s"
avisar RESULTADO=
comprobar "Telegram: sin resultado avisa que falló" contiene "$(cat "$FLACSO_TEST_ROOT/telegram")" "falló el despliegue"
avisar CURL_CODIGO=22
comprobar "Telegram: un error no hace fallar el workflow" es "$CODIGO" 0
comprobar "Telegram: no muestra el token" no_contiene "$SALIDA" secreto
avisar TELEGRAM_BOT_TOKEN=
comprobar "Telegram: se omite sin secretos" contiene "$CODIGO $SALIDA" "0 ::warning::Sin aviso"

echo
((FALLOS == 0)) || { echo "$FALLOS pruebas fallidas"; exit 1; }
echo "Todas las pruebas pasaron"
