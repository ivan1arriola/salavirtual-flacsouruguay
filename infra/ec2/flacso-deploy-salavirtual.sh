#!/usr/bin/env bash
# Operación fija de despliegue de Sala Virtual. infra/ec2/instalar.sh la copia a
# /usr/local/sbin/flacso-deploy-salavirtual (root:root 0755) y la invoca el documento SSM
# FlacsoSalaVirtualDeploy. Un despliegue nunca actualiza este archivo.
#
#   flacso-deploy-salavirtual deploy   <sha> <sha256> <url prefirmada | /ruta/local.tar.gz>
#   flacso-deploy-salavirtual rollback <sha>
#   flacso-deploy-salavirtual status
#
# Lo que trae el artefacto se trata como datos: root solo mueve `current` y reinicia unidades.
# La salida llega a los registros públicos de GitHub, por eso no incluye logs de la aplicación.
set -euo pipefail
umask 022
cd /

if [[ $EUID -eq 0 ]]; then
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin
  RAIZ=""
  ESPERA_BLOQUEO=300
  INTENTOS_SALUD=30
else
  # Solo para test/deploy-salavirtual.test.sh.
  RAIZ="${FLACSO_TEST_ROOT:?este script se ejecuta como root}"
  ESPERA_BLOQUEO=1
  INTENTOS_SALUD=2
fi

BASE="$RAIZ/srv/apps/salavirtual-flacso"
RELEASES="$BASE/releases"
ENV_FILE="$BASE/shared/.env.production"
ESTADO="$RAIZ/var/lib/flacso-deploy/salavirtual"
# Fuera de /run/lock, donde cualquier usuario del servidor podría retenerlo.
BLOQUEO="$ESTADO/deploy.lock"
UNIDADES="$RAIZ/etc/systemd/system"
WEB=salavirtual.service
WORKER=salavirtual-zoom-archivos.service
SALUD=http://127.0.0.1:3101/api/health

# Iguales a los allowedPattern de infra/aws/FlacsoSalaVirtualDeploy.json (lo comprueba Vitest).
RE_SHA='^[0-9a-f]{40}$'
RE_SHA256='^[0-9a-f]{64}$'
RE_URL='^https://flacso-deploy-artifacts-577638382865\.s3\.us-east-1\.amazonaws\.com/salavirtual/[0-9a-f]{40}\.tar\.gz\?[A-Za-z0-9%&=._~/+-]{1,4096}$'
RE_LOCAL='^/[A-Za-z0-9/._-]+\.tar\.gz$'

TEMPORAL=""
WORKER_DETENIDO=0
SIN_CONFIRMAR="" # release al que se vuelve si el script termina antes de comprobar la salud

fallar() {
  echo "ERROR: $1" >&2
  exit "${2:-1}"
}

# 9>&-: un proceso sin privilegios no debe heredar el bloqueo ni poder soltarlo.
como_deploy() { runuser -u deploy-salavirtual -- env -i PATH=/usr/bin:/bin LC_ALL=C.UTF-8 "$@" 9>&-; }
como_app() {
  runuser -u salavirtual -- env -i PATH=/usr/bin:/bin LC_ALL=C.UTF-8 HOME=/tmp CHECKPOINT_DISABLE=1 "$@" 9>&-
}

release_activo() { [[ ! -L "$BASE/current" ]] || readlink -f "$BASE/current" || true; }

sano() { curl --fail --silent --max-time 5 "$SALUD" 2>/dev/null | grep -q '"database":"ok"'; }

esperar_salud() {
  local intento
  for ((intento = 0; intento < INTENTOS_SALUD; intento++)); do
    sano && return 0
    sleep 2
  done
  return 1
}

arrancar_worker() {
  systemctl is-enabled --quiet "$WORKER" 2>/dev/null || return 0
  if [[ -f "$BASE/current/zoom-archivos-worker.cjs" ]]; then
    systemctl restart "$WORKER" || echo "AVISO: no se pudo reiniciar $WORKER." >&2
  else
    echo "AVISO: el release vigente no incluye el worker de Zoom; queda detenido." >&2
  fi
}

# Corre en toda salida, también si falla la migración: el worker vuelve con el release vigente.
al_salir() {
  local codigo=$?
  trap - EXIT
  if [[ -n "$SIN_CONFIRMAR" ]]; then
    echo "Interrumpido antes de comprobar la salud: se restaura ${SIN_CONFIRMAR##*/}." >&2
    apuntar_current "$SIN_CONFIRMAR"
    systemctl restart "$WEB" || true
  fi
  [[ -z "$TEMPORAL" ]] || como_deploy rm -rf "$TEMPORAL" "$RELEASES/.nuevo-$SHA" || true
  [[ "$WORKER_DETENIDO" -eq 0 ]] || arrancar_worker
  exit "$codigo"
}
trap al_salir EXIT
trap 'exit 143' TERM INT HUP

tomar_bloqueo() {
  (umask 077 && : >>"$BLOQUEO")
  exec 9<"$BLOQUEO"
  flock -w "$ESPERA_BLOQUEO" 9 || fallar "otro despliegue de Sala Virtual sigue en curso." 3
}

detener_worker() {
  WORKER_DETENIDO=1
  systemctl stop "$WORKER" 2>/dev/null || true
}

apuntar_current() {
  ln -sfn "$1" "$BASE/.current-nuevo"
  mv -Tf "$BASE/.current-nuevo" "$BASE/current"
}

# Cambia `current`, reinicia y comprueba. Si el release no queda sano, restaura el anterior.
activar() {
  local destino="$1" previo
  previo="$(release_activo)"
  [[ ! -d "$previo" || "$previo" == "$destino" ]] || SIN_CONFIRMAR="$previo"
  apuntar_current "$destino"
  systemctl restart "$WEB" || true
  if esperar_salud; then
    SIN_CONFIRMAR=""
    [[ -z "$previo" || "$previo" == "$destino" ]] || basename "$previo" >"$ESTADO/anterior"
    return 0
  fi

  echo "El healthcheck falló con ${destino##*/}. Logs en el servidor: journalctl -u $WEB -n 100" >&2
  [[ -d "$previo" && "$previo" != "$destino" ]] || fallar "no hay release anterior al cual volver." 2
  apuntar_current "$previo"
  SIN_CONFIRMAR=""
  systemctl restart "$WEB" || true
  echo "Código restaurado a ${previo##*/}. Las migraciones de base de datos NO se revierten." >&2
  esperar_salud || fallar "CRÍTICO: el release anterior tampoco responde. Requiere intervención." 2
  echo "RESULTADO=revertido"
  exit 1
}

manifiesto() { # imprime "<sha> <commits>" de un release
  local contenido
  contenido="$(como_deploy cat "$1/release.json" 2>/dev/null)" || return 1
  [[ "$contenido" =~ ^\{\"sha\":\"([0-9a-f]{40})\",\"commits\":([0-9]{1,9})\}$ ]] || return 1
  echo "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}"
}

descargar_y_extraer() {
  local origen="$1" sha256="$2" archivo nuevo="$RELEASES/.nuevo-$SHA" enlace
  TEMPORAL="$(como_deploy mktemp -d "$ESTADO/staging/XXXXXXXX")"
  archivo="$TEMPORAL/artefacto.tar.gz"

  if [[ "$origen" == /* ]]; then
    # shellcheck disable=SC2016 # $1 se expande en la shell del usuario de despliegue.
    como_deploy sh -c 'cat >"$1"' sh "$archivo" <"$origen"
  else
    # La URL firmada va por stdin para que no aparezca en la lista de procesos.
    printf 'url = "%s"\n' "$origen" |
      como_deploy curl --config - --proto '=https' --fail --silent --show-error --retry 3 \
        --retry-max-time 240 --connect-timeout 10 --max-time 240 --max-filesize 600000000 --output "$archivo" ||
      fallar "no se pudo descargar el artefacto."
  fi
  [[ "$(como_deploy sha256sum "$archivo" | cut -d' ' -f1)" == "$sha256" ]] ||
    fallar "el SHA-256 del artefacto no coincide."

  como_deploy tar -tzf "$archivo" >/dev/null || fallar "el artefacto no es un tar.gz válido."
  if como_deploy tar -tzf "$archivo" | grep -E '^/|(^|/)\.\.(/|$)|(^|/)\.env' >/dev/null; then
    fallar "el artefacto contiene rutas no permitidas o archivos .env."
  fi

  como_deploy rm -rf "$nuevo"
  como_deploy mkdir "$nuevo"
  como_deploy tar -xzf "$archivo" -C "$nuevo" --no-same-owner --no-same-permissions
  [[ -z "$(como_deploy find "$nuevo" ! -type f ! -type d ! -type l -print -quit)" ]] ||
    fallar "el artefacto contiene archivos especiales."
  # Next usa enlaces internos en .next/node_modules; se rechazan los que salen del release.
  while IFS= read -r -d '' enlace; do
    [[ "$(como_deploy realpath -m "$enlace")" == "$nuevo"/* ]] ||
      fallar "el artefacto contiene un enlace que sale del release."
  done < <(como_deploy find "$nuevo" -type l -print0)

  local requerido
  for requerido in server.js .next/static node_modules/@prisma/client zoom-archivos-worker.cjs \
    prisma/schema.prisma prisma/migrations prisma-cli/node_modules/prisma/build/index.js; do
    como_deploy test -e "$nuevo/$requerido" || fallar "falta $requerido en el artefacto."
  done
  [[ "$(manifiesto "$nuevo")" == "$SHA "* ]] || fallar "release.json no corresponde al commit pedido."
  como_deploy mv -T "$nuevo" "$RELEASES/$SHA"
}

avisar_unidades() {
  local unidad
  for unidad in "$UNIDADES"/salavirtual*.service "$UNIDADES"/salavirtual*.timer; do
    [[ -f "$unidad" ]] || continue
    como_deploy cmp -s "$unidad" "$1/sistema/${unidad##*/}" ||
      echo "AVISO: ${unidad##*/} difiere de la versión del release. La actualiza un administrador con instalar.sh."
  done
}

migrar() {
  local registro="$ESTADO/migracion.log"
  # Los errores de Prisma pueden citar datos y el host de la base: quedan en un archivo de root.
  if (umask 077 && como_app node --env-file="$ENV_FILE" \
    "$1/prisma-cli/node_modules/prisma/build/index.js" migrate deploy \
    --schema "$1/prisma/schema.prisma" >"$registro" 2>&1); then
    grep -E '^(No pending|Applying migration|All migrations)' "$registro" || true
  else
    fallar "falló la migración; no se activó el release. Detalle en el servidor: $registro"
  fi
}

desplegar() {
  local sha256="$1" origen="$2" release="$RELEASES/$SHA" nuevo activo
  [[ "$sha256" =~ $RE_SHA256 ]] || fallar "SHA-256 inválido." 2
  [[ "$origen" =~ $RE_LOCAL || ( "$origen" =~ $RE_URL && "$origen" == *"/salavirtual/$SHA.tar.gz?"* ) ]] ||
    fallar "origen del artefacto inválido." 2
  [[ -f "$ENV_FILE" ]] || fallar "falta $ENV_FILE." 4
  tomar_bloqueo

  if [[ "$(release_activo)" == "$release" ]] && sano; then
    echo "El commit $SHA ya está activo y sano."
    echo "RESULTADO=sin-cambios"
    return 0
  fi

  if [[ -d "$release" ]]; then
    # Solo se llega aquí con un directorio completo: el mv final de la extracción es atómico.
    manifiesto "$release" >/dev/null || fallar "$release existe y no proviene de un artefacto."
  else
    descargar_y_extraer "$origen" "$sha256"
  fi

  nuevo="$(manifiesto "$release")"
  if activo="$(manifiesto "$(release_activo)")" && ((10#${nuevo#* } < 10#${activo#* })); then
    echo "RESULTADO=obsoleto"
    fallar "el commit pedido es anterior al activo. Para volver atrás use rollback." 75
  fi

  avisar_unidades "$release"
  detener_worker
  migrar "$release"
  activar "$release"
  echo "Activo: $SHA"
  echo "RESULTADO=desplegado"
}

volver() {
  local release="$RELEASES/$SHA"
  tomar_bloqueo
  [[ -f "$release/server.js" && ! -L "$release" ]] || fallar "el release $SHA no está en el servidor."
  if [[ "$(release_activo)" == "$release" ]] && sano; then
    echo "El commit $SHA ya está activo y sano."
    echo "RESULTADO=sin-cambios"
    return 0
  fi
  detener_worker
  activar "$release"
  echo "Activo: $SHA. Las migraciones de base de datos NO se revirtieron."
  echo "RESULTADO=rollback"
}

mostrar_estado() {
  local unidad
  echo "Activo:   $(basename "$(release_activo)")"
  echo "Anterior: $(cat "$ESTADO/anterior" 2>/dev/null || echo desconocido)"
  if sano; then echo "Salud:    ok"; else echo "Salud:    FALLA"; fi
  for unidad in "$WEB" "$WORKER" "$UNIDADES"/salavirtual*.timer; do
    unidad="${unidad##*/}"
    echo "$unidad: $(systemctl is-active "$unidad" 2>/dev/null || true)"
  done
  avisar_unidades "$(release_activo)"
  echo "RESULTADO=estado"
}

ACCION="${1:-}"
SHA="${2:-}"
case "$ACCION" in
  deploy | rollback)
    [[ "$SHA" =~ $RE_SHA ]] || fallar "SHA inválido." 2
    if [[ "$ACCION" == deploy ]]; then desplegar "${3:-}" "${4:-}"; else volver; fi
    ;;
  status) mostrar_estado ;;
  *) fallar "acción inválida: use deploy, rollback o status." 2 ;;
esac
