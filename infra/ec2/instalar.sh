#!/usr/bin/env bash
# Instalación administrativa del despliegue por artefactos. Idempotente.
#
#   sudo bash instalar.sh             muestra lo que haría
#   sudo bash instalar.sh --aplicar   aplica los cambios
#   sudo bash instalar.sh --revertir  restaura dueños, permisos y unidades previos
#
# No reinicia la aplicación, no habilita unidades y no toca los *.service.d locales.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 022

MODO="${1:-simular}"
case "$MODO" in simular | --aplicar | --revertir) ;; *) echo "Opción desconocida: $MODO" >&2; exit 2 ;; esac
[[ $EUID -eq 0 ]] || { echo "Ejecutar como root." >&2; exit 1; }

ORIGEN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE=/srv/apps/salavirtual-flacso
ESTADO=/var/lib/flacso-deploy/salavirtual
PREVIO="$ESTADO/backups/previo"
USUARIO=deploy-salavirtual
UNIDADES=/etc/systemd/system

# El primero es el bloqueo de la vía anterior; el segundo existe después del primer despliegue nuevo.
for bloqueo in /run/lock/salavirtual-deploy.lock "$ESTADO/deploy.lock"; do
  [[ -e "$bloqueo" ]] || continue
  exec {descriptor}<"$bloqueo"
  flock -n "$descriptor" || { echo "Hay un despliegue en curso." >&2; exit 3; }
done

if [[ "$MODO" == --revertir ]]; then
  [[ -f "$PREVIO/permisos" ]] || { echo "No hay estado previo guardado en $PREVIO." >&2; exit 1; }
  while read -r dueno modo ruta; do
    chown "$dueno" "$ruta"
    chmod "$modo" "$ruta"
  done <"$PREVIO/permisos"
  cp -a "$PREVIO"/unidades/. "$UNIDADES/"
  systemctl daemon-reload
  echo "Restaurado. Quedan instalados, sin uso, $USUARIO y /usr/local/sbin/flacso-deploy-salavirtual."
  exit 0
fi

hacer() {
  printf '+'
  printf ' %q' "$@"
  echo
  [[ "$MODO" != --aplicar ]] || "$@"
}

for archivo in flacso-deploy-salavirtual.sh check-google-ops-health.sh; do
  [[ -f "$ORIGEN/$archivo" && ! -L "$ORIGEN/$archivo" ]] || { echo "Falta $ORIGEN/$archivo" >&2; exit 1; }
  bash -n "$ORIGEN/$archivo"
done
comprobar_directorios() {
  local ruta
  for ruta in "$BASE" "$BASE/shared" "$BASE/releases"; do
    [[ -d "$ruta" && ! -L "$ruta" ]] || { echo "$ruta no es un directorio." >&2; exit 1; }
  done
}
comprobar_directorios

echo "== Usuario y directorios de estado"
id "$USUARIO" >/dev/null 2>&1 ||
  hacer useradd --system --user-group --no-create-home --home-dir "$ESTADO" --shell /usr/sbin/nologin "$USUARIO"
hacer install -d -o root -g root -m 0755 /var/lib/flacso-deploy "$ESTADO"
hacer install -d -o "$USUARIO" -g "$USUARIO" -m 0700 "$ESTADO/staging"
hacer install -d -o root -g root -m 0700 "$ESTADO/backups"

if [[ ! -e "$PREVIO/permisos" ]]; then
  echo "== Copia del estado previo en $PREVIO"
  if [[ "$MODO" == --aplicar ]]; then
    install -d -m 0700 "$PREVIO/unidades"
    find "$UNIDADES" -maxdepth 1 -type f -name 'salavirtual*' -exec cp -a -t "$PREVIO/unidades" {} +
    stat -c '%U:%G %a %n' "$BASE" "$BASE/shared" "$BASE/releases" >"$PREVIO/permisos"
  else
    stat -c '  %U:%G %a %n' "$BASE" "$BASE/shared" "$BASE/releases"
  fi
fi

echo "== Programas fijos"
hacer install -D -o root -g root -m 0755 "$ORIGEN/flacso-deploy-salavirtual.sh" /usr/local/sbin/flacso-deploy-salavirtual
hacer install -D -o root -g root -m 0755 "$ORIGEN/check-google-ops-health.sh" /usr/local/libexec/flacso/check-google-ops-health.sh

echo "== Unidades ya instaladas que cambian"
for unidad in "$ORIGEN"/salavirtual*.service "$ORIGEN"/salavirtual*.timer; do
  nombre="${unidad##*/}"
  if [[ ! -e "$UNIDADES/$nombre" ]]; then
    echo "  $nombre no está instalada; no se instala sola."
  elif ! cmp -s "$unidad" "$UNIDADES/$nombre"; then
    hacer install -o root -g root -m 0644 "$unidad" "$UNIDADES/$nombre"
  fi
done
hacer systemctl daemon-reload

echo "== Dueños: la aplicación deja de poder reemplazar current, shared y los releases"
# BASE primero: desde ahí la aplicación ya no puede cambiar lo que se comprueba después.
hacer chown root:root "$BASE"
comprobar_directorios
hacer chown root:root "$BASE/shared"
activo="$(readlink -f "$BASE/current")"
if [[ "$activo" == "$BASE/releases/"* && "$(stat -c %U "$activo")" == salavirtual ]]; then
  hacer chown -Rh root:root "$activo"
fi
hacer chown "$USUARIO:$USUARIO" "$BASE/releases"
hacer chmod 0755 "$BASE" "$BASE/shared" "$BASE/releases"

if [[ "$MODO" == --aplicar ]]; then
  if id -nG "$USUARIO" | tr ' ' '\n' | grep -qxE 'sudo|docker|adm|lxd|salavirtual'; then
    echo "ERROR: $USUARIO pertenece a un grupo privilegiado." >&2
    exit 1
  fi
  if runuser -u "$USUARIO" -- test -r "$BASE/shared/.env.production"; then
    echo "ERROR: $USUARIO puede leer .env.production." >&2
    exit 1
  fi
  echo "Instalado."
else
  echo "Simulación: no se cambió nada. Repita con --aplicar."
fi
